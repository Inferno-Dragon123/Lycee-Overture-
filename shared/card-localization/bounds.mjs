import { findPanelEdges } from './panel-edges.mjs';

export const CARD_WIDTH = 372;
export const CARD_HEIGHT = 520;
export const FRAMED_SCAN_FROM = 200;

// The four polylines are the user's reference boundaries in original pixels.
const fixedFrames = {
  character: { left: 109, bottomEdge: [[109, 456], [289.5, 456.5], [295, 452], [372, 452]] },
  event: { left: 0, bottomEdge: [[0, 465.5], [289.9, 465.5], [294, 461], [372, 461]] },
  item: { left: 0, bottomEdge: [[0, 465.5], [286.6, 465.5], [294, 461], [372, 461]] },
  field: { left: 0, bottomEdge: [[0, 465.5], [287, 465.5], [294, 461], [372, 461]] },
};

export function framedEffectTemplate(type) {
  const { left, bottomEdge } = fixedFrames[type];
  return { left, right: CARD_WIDTH, bottom: Math.floor(Math.min(...bottomEdge.map(([, y]) => y))),
    bottomEdge, scanFrom: FRAMED_SCAN_FROM, border: 'light-neutral', handDivider: 'tinted' };
}

const integerBetween = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const borderLevels = {
  white: { brightness: 222, chroma: 18, coverage: 0.9 },
  'light-neutral': { brightness: 190, chroma: 26, coverage: 0.88 },
};
const tintedDividerLevels = { brightness: 150, chroma: 30, coverage: 0.82 };

function neutralCoverage({ data, info }, left, right, y, brightness, chroma) {
  let neutral = 0;
  for (let x = left; x < right; x++) {
    const offset = (y * info.width + x) * info.channels;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    if (Math.min(r, g, b) >= brightness && Math.max(r, g, b) - Math.min(r, g, b) <= chroma
      && data[offset + 3] >= 240) neutral++;
  }
  return neutral / (right - left);
}

function scanBands(pixels, left, right, from, to, { brightness, chroma, coverage }) {
  const bands = [];
  for (let y = from; y <= to; y++) {
    if (neutralCoverage(pixels, left, right, y, brightness, chroma) < coverage) continue;

    const last = bands.at(-1);
    if (last?.end === y) last.end++;
    else bands.push({ start: y, end: y + 1 });
  }
  return bands.filter(band => band.end - band.start <= 4);
}

function redPanelCoverage({ data, info }, left, right, y) {
  let red = 0;
  for (let x = left; x < right; x++) {
    const offset = (y * info.width + x) * info.channels;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    // Warm field panels are usually yellower than the red hand-effect panels.
    if (r < 185 && r - Math.max(g, b) >= 16 && b >= g - 12 && data[offset + 3] >= 240) red++;
  }
  return red / (right - left);
}

export function locateFramedEffectAreas(pixels, type, hasHand, bounds = {}) {
  return locateEffectAreas(pixels, framedEffectTemplate(type), hasHand, bounds);
}

export function findTintedHandDividers(pixels, { left, right, top, bottom }) {
  const redCoverage = [];
  for (let y = top; y < bottom; y++) {
    redCoverage.push(redPanelCoverage(pixels, left, right, y));
  }
  const average = (start, end) => redCoverage.slice(start, end).reduce((sum, value) => sum + value, 0) / (end - start);
  const end = redCoverage.length;
  const dividers = [];
  for (let row = 8; row < end - 4; row++) {
    if (redCoverage[row] - redCoverage[row - 1] < 0.3 || average(row - 4, row) > 0.42
      || average(Math.max(row, end - 10), end) < 0.6) continue;
    const y = top + row;
    const band = scanBands(pixels, left, right, Math.max(top, y - 5), y - 1, tintedDividerLevels)
      .find(candidate => candidate.end === y);
    if (average(row, row + 4) >= 0.72 || (band && redCoverage[row] >= 0.82 && redCoverage[row + 1] >= 0.72)) {
      dividers.push(band ?? { start: y, end: y });
    }
  }
  return dividers;
}

export function locateEffectAreas(pixels, template, hasHand, bounds = {}) {
  const { left, right, bottom, scanFrom, transparent = false, border = 'white', handDivider = 'line' } = template;
  if (!integerBetween(left, 0, CARD_WIDTH - 1) || !integerBetween(right, left + 1, CARD_WIDTH)
    || !integerBetween(bottom, 1, CARD_HEIGHT) || !integerBetween(scanFrom, 0, bottom - 1)
    || !Object.hasOwn(borderLevels, border) || !['line', 'tinted'].includes(handDivider)) {
    throw new RangeError('效果框模板坐标无效。');
  }
  const { top, separator } = bounds;
  if ((top !== undefined && !integerBetween(top, scanFrom, bottom - 1))
    || (separator !== undefined && (!hasHand || !integerBetween(separator, (top ?? scanFrom) + 1, bottom - 1)))) {
    throw new RangeError('手动效果框坐标无效。');
  }

  if (transparent && (top === undefined || (hasHand && separator === undefined))) {
    return { status: 'review', reason: 'manual-bounds-required' };
  }

  const banded = locateBandedEffectAreas(pixels, template, hasHand, bounds);
  if (!template.bottomEdge || top !== undefined || separator !== undefined) return banded;

  const edges = findPanelEdges(pixels, template, hasHand);
  if (edges.top === undefined) return banded;
  if (banded.status === 'ok') {
    // Preserve established stripe boundaries when both detectors agree on the panel.
    const sameTop = Math.abs(banded.regular.top - edges.top) <= 3;
    if (hasHand && (!edges.divider || (sameTop && Math.abs(banded.hand.top - edges.divider.end) <= 3))) {
      return banded;
    }
    if (!hasHand && sameTop) return banded;
  }
  if (!hasHand || edges.divider) return effectAreas(template, edges.top, edges.divider);
  return locateBandedEffectAreas(pixels, template, true, { top: edges.top });
}

function locateBandedEffectAreas(pixels, template, hasHand, { top, separator }) {
  const { left, right, bottom, scanFrom, transparent = false, border = 'white', handDivider = 'line' } = template;
  // Fixed left and right coordinates describe the writable interior. Detected bands are preserved.
  const unknownTop = top === undefined;
  const unknownSeparator = hasHand && separator === undefined;
  const levels = borderLevels[border];
  const manualDividerLevels = handDivider === 'tinted' ? tintedDividerLevels : levels;
  const knownDivider = separator !== undefined && !transparent
    ? scanBands(pixels, left, right, Math.max(top ?? scanFrom, separator - 5), separator - 1, manualDividerLevels)
      .find(band => band.end === separator)
    : undefined;
  const candidates = unknownTop || unknownSeparator
    ? scanBands(pixels, left, right, top ?? scanFrom, (knownDivider?.start ?? separator ?? bottom) - 1, levels)
    : [];
  let tintedDivider;
  const topCount = Number(unknownTop);
  if (handDivider === 'tinted' && unknownSeparator && candidates.length === topCount) {
    const start = top ?? candidates[0].end;
    const dividers = findTintedHandDividers(pixels, { left, right, top: start, bottom });
    if (dividers.length !== 1) return { status: 'review', reason: 'ambiguous-tinted-divider', candidates: dividers };
    tintedDivider = dividers[0];
  } else if (candidates.length !== topCount + Number(unknownSeparator)) {
    return { status: 'review', reason: 'ambiguous-bounds', candidates };
  }

  const start = top ?? candidates[0].end;
  const divider = hasHand
    ? (unknownSeparator ? tintedDivider ?? candidates.at(-1) : knownDivider ?? { start: separator, end: separator })
    : undefined;
  return effectAreas(template, start, divider);
}

function effectAreas({ left, right, bottom }, start, divider) {
  const regular = { left, top: start, right, bottom: divider?.start ?? bottom };
  const hand = divider ? { left, top: divider.end, right, bottom } : null;
  if (regular.top >= regular.bottom || (hand && hand.top >= hand.bottom)) {
    return { status: 'review', reason: 'empty-effect-area' };
  }
  return { status: 'ok', regular, hand };
}
