import { cardFaceCodePattern } from '../../../../../shared/domain/card-faces';

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const code = getRouterParam(event, 'code') ?? '';
  const version = /^([a-f0-9]{32})\.png$/u.exec(getRouterParam(event, 'version') ?? '')?.[1];
  if (code.length > 24 || !cardFaceCodePattern.test(code) || !version) throw localizedFaceNotFound();

  const config = useRuntimeConfig(event);
  const service = await getLocalizedCardFaces(config.cardLocalizationManifest, config.cardLocalizationOriginalOrigin);
  if (!service) throw localizedFaceNotFound();
  const png = await service.png(code, version, (await getCatalog()).byCode);
  setResponseHeaders(event, {
    'Content-Type': 'image/png',
    'Content-Length': png.length,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  return png;
});
