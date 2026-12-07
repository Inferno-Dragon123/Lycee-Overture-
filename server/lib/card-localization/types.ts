export interface FixedCardEffectTemplate {
  mode?: 'manual';
  left: number;
  right: number;
  bottom: number;
  scanFrom: number;
  transparent?: boolean;
  border?: 'white' | 'light-neutral';
  handDivider?: 'line' | 'tinted';
  compact?: boolean;
}

export type CardEffectTemplate = FixedCardEffectTemplate | { mode: 'auto-framed'; transparent?: boolean };

export interface CardEffectBounds {
  top?: number;
  separator?: number;
}
