export type CardFaceLanguage = 'original' | 'zh';

export interface LocalizedCardFace {
  url: string;
  sourceCode: string;
}

export interface LocalizedCardFaces {
  faces: Record<string, LocalizedCardFace>;
  unavailable: string[];
}

export const cardFaceLanguages = [
  { value: 'original', label: '原版卡图' },
  { value: 'zh', label: '汉化卡图' },
] satisfies { value: CardFaceLanguage; label: string }[];

export const cardFaceCodePattern = /^LO-(\d{4,8})(?:-?[A-Z][A-Z0-9]*|-[0-9][A-Z0-9]*)?$/u;
export const localizedCardFaceVersionPattern = /^[a-f0-9]{32}$/u;

export function baseCardFaceCode(code: string) {
  const number = cardFaceCodePattern.exec(code)?.[1];
  return number ? `LO-${number}` : undefined;
}

export function localizedCardFaceUrl(code: string, version: string) {
  return `/api/cards/${encodeURIComponent(code)}/localized/${version}.png`;
}
