import calibrations from './panel-calibrations.json' with { type: 'json' };

const originalPanels = new Map(Object.values(calibrations).map(
  ([sha256, type, top, separator]) => [sha256, { type, bounds: { top, separator } }],
));

export const calibratedPanel = sha256 => originalPanels.get(sha256);
export const hasPanelCalibration = code => Object.hasOwn(calibrations, code);
