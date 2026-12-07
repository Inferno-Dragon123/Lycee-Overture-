import { normalizeCode } from "../../../../shared/domain/catalog";
import { cardFaceCodePattern } from "../../../../shared/domain/card-faces";

export default defineEventHandler(async (event) => {
  const code = normalizeCode(getRouterParam(event, "code") ?? "");
  const card = (await getCatalog()).byCode.get(code);
  if (!card) throw createError({ statusCode: 404, statusMessage: "Card not found" });
  try {
    const sample = `${code}.png`;
    const artwork = cardFaceCodePattern.test(code) && card.img === `/localization-samples/${sample}`
      ? { body: await useStorage('assets:localization-samples').getItemRaw<Buffer>(sample), contentType: 'image/png' }
      : await loadCardArtwork(card.img);
    if (!artwork.body?.length) throw new Error('Card artwork unavailable');
    setResponseHeader(event, "Content-Type", artwork.contentType);
    setResponseHeader(event, "Cache-Control", "public, max-age=3600");
    setResponseHeader(event, "X-Content-Type-Options", "nosniff");
    return artwork.body;
  } catch {
    setResponseHeader(event, "Cache-Control", "no-store");
    throw createError({ statusCode: 502, statusMessage: "Card artwork temporarily unavailable" });
  }
});
