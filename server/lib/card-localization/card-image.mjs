import sharp from 'sharp';
import { CARD_HEIGHT, CARD_WIDTH } from '../../../shared/card-localization/bounds.mjs';

export async function readCardPixels(image, normalizeSize = false) {
  const input = sharp(image, { limitInputPixels: CARD_WIDTH * CARD_HEIGHT * (normalizeSize ? 4 : 1), failOn: 'error' });
  const { width, height, pages = 1 } = await input.metadata();
  const exact = width === CARD_WIDTH && height === CARD_HEIGHT;
  if (pages !== 1 || (!exact && (!normalizeSize || !width || !height || Math.abs(width * CARD_HEIGHT / (height * CARD_WIDTH) - 1) > .01))) {
    throw new RangeError(`原图和底图需要是 ${CARD_WIDTH}×${CARD_HEIGHT} 的单张图片。`);
  }
  if (!exact) input.resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'fill' });
  return input.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
