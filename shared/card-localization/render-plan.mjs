import { framedEffectTemplate, locateEffectAreas } from './bounds.mjs';
import { CARD_TEXT_PADDING, expandEffectLayout, layoutEffects, MIN_CARD_TEXT_PADDING, MIN_CARD_TEXT_SIZE, MIN_FRAMED_CARD_TEXT_SIZE, prepareBlocks } from './layout.mjs';
import { calibratedPanel } from './panel-calibrations.mjs';

const handStyle = { color: '#681018', opacity: 0.9 };
const effectStyles = {
  character: { color: '#02143F', opacity: 0.75 },
  event: handStyle,
  item: { color: '#065120', opacity: 0.9 },
  field: { color: '#70510B', opacity: 0.9 },
};
export const textColors = { base: '#99d09b', body: '#ffffff' };

export function cardRenderOptions(type, template, { scale = 2, minSize: requestedMinSize = /** @type {number | undefined} */ (undefined),
  maxSize = 16, padding = CARD_TEXT_PADDING } = {}) {
  if (!Object.hasOwn(effectStyles, type)) throw new RangeError('卡牌类型无效。');
  const dense = template.mode === 'auto-framed' || template.compact === true;
  const minimum = dense ? MIN_FRAMED_CARD_TEXT_SIZE : MIN_CARD_TEXT_SIZE;
  const minSize = requestedMinSize ?? minimum;
  if (![1, 2].includes(scale) || !Number.isInteger(minSize) || !Number.isInteger(maxSize)
    || minSize < minimum || maxSize > 16 || maxSize < minSize || !Number.isInteger(padding) || padding < MIN_CARD_TEXT_PADDING) {
    throw new RangeError('字号、缩放倍率或留边无效。');
  }
  return { scale, minSize, maxSize, padding, dense };
}

export async function planCardEffects({ type, template, bounds = undefined, regular, hand, font, iconPack,
  options: { minSize, maxSize, padding, dense }, readGeometry, hashPixels }) {
  const standardFrame = template.mode === 'auto-framed';
  const [regularBlocks, handBlocks] = await Promise.all([
    prepareBlocks(regular, iconPack), prepareBlocks(hand, iconPack),
  ]);
  const hasContent = blocks => blocks.some(({ tokens }) => tokens.some(token => token.icons || token.text.trim()));
  const hasRegular = hasContent(regularBlocks);
  const hasHand = hasContent(handBlocks);
  if (!hasRegular && !hasHand) return { status: 'review', reason: 'empty-translation' };

  const split = hasRegular && hasHand;
  const geometryPixels = await readGeometry();
  const frame = standardFrame ? { ...framedEffectTemplate(type), transparent: template.transparent } : template;
  const calibration = standardFrame && !template.transparent && bounds?.top === undefined && bounds?.separator === undefined
    ? calibratedPanel(await hashPixels(geometryPixels.data)) : undefined;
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
  return {
    status: 'ok', sections, layout, bottomEdge: frame.bottomEdge,
    details: {
      fontSize: layout.size, areas, bottomEdge: frame.bottomEdge,
      verticalPadding: layout.verticalPadding, topExpansion, dividerShift,
      ...(calibration ? { calibrated: true } : {}),
      lineCounts: layout.sections.map(lines => lines.length),
      iconLabels: layout.sections.flat().flatMap(line => line.icons.map(({ icon }) => icon.label)),
    },
  };
}

export function bottomRows(edge, left, width, scale) {
  let segment = 0;
  return Array.from({ length: width }, (_, column) => {
    const x = left + (column + 0.5) / scale;
    while (segment < edge.length - 2 && x > edge[segment + 1][0]) segment++;
    const [x1, y1] = edge[segment];
    const [x2, y2] = edge[segment + 1];
    return Math.ceil((y1 + (y2 - y1) * (x - x1) / (x2 - x1)) * scale - 0.5);
  });
}
