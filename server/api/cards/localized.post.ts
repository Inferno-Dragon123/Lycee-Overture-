import { cardFaceCodePattern, localizedCardFaceVersionPattern } from '../../../shared/domain/card-faces';

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  await assertWorkflowBodySize(event, 24 * 1024);
  const body = await readBody<{ codes?: unknown; prepare?: unknown; known?: unknown }>(event);
  if (!Array.isArray(body?.codes) || body.codes.length > 200 || body.codes.some(code => (
    typeof code !== 'string' || code.length > 24 || !cardFaceCodePattern.test(code)
  )) || (body.prepare !== undefined && typeof body.prepare !== 'boolean')) {
    throw createError({ statusCode: 400, message: '每次最多查询 200 个完整卡号。' });
  }
  const codes = new Set<string>(body.codes);
  const known = body.known as Readonly<Record<string, string>> | undefined;
  if (known !== undefined && (!known || typeof known !== 'object' || Array.isArray(known)
    || Object.entries(known).some(([code, version]) => (
      !codes.has(code) || typeof version !== 'string' || !localizedCardFaceVersionPattern.test(version)
    )))) {
    throw createError({ statusCode: 400, message: '卡图版本需要对应本次查询的卡号。' });
  }
  const config = useRuntimeConfig(event);
  const service = await getLocalizedCardFaces(config.cardLocalizationManifest, config.cardLocalizationOriginalOrigin);
  if (!service || !codes.size) return { faces: {}, unavailable: [...codes] };
  return service.list([...codes], (await getCatalog()).byCode, body.prepare ?? false, known);
});
