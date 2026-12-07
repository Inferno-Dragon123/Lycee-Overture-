import { createHash } from 'node:crypto';
import calibrations from './panel-calibrations.json' with { type: 'json' };

const originalPanels = new Map(Object.values(calibrations).map(
  ([sha256, type, top, separator]) => [sha256, { type, bounds: { top, separator } }],
));

export function calibratedPanel(pixels) {
  const sha256 = createHash('sha256').update(pixels.data).digest('hex');
  return originalPanels.get(sha256);
}
