import { cardFaceCodePattern, localizedCardFaceVersionPattern } from '#shared/domain/card-faces';
import syncScript from './tts-card-sync.lua?raw';

type TtsObject = Record<string, unknown>;

export function addLocalizedTtsSync(save: { ObjectStates: TtsObject[] }, quantities: Readonly<Record<string, number>>,
  faces: Readonly<Record<string, string>>, origin: string,
  deckId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')) {
  const deck = save.ObjectStates[0];
  if (!deck) return;
  const endpoint = new URL('/api/cards/localized', origin);
  if (!['https:', 'http:'].includes(endpoint.protocol)) throw new Error('TTS 汉化卡图需要可访问的网站地址。');

  const cards = Array.isArray(deck.ContainedObjects) ? deck.ContainedObjects as TtsObject[] : [deck];
  const counts: Record<string, number> = {};
  for (const card of cards) {
    const code = String(card.Nickname);
    const face = new URL(faces[code]!);
    const pathPrefix = `/api/cards/${encodeURIComponent(code)}/localized/`;
    const file = face.pathname.slice(pathPrefix.length);
    if (!cardFaceCodePattern.test(code) || face.origin !== endpoint.origin || !face.pathname.startsWith(pathPrefix)
      || !file.endsWith('.png') || face.search || face.hash || face.username || face.password
      || !localizedCardFaceVersionPattern.test(file.slice(0, -4))) {
      throw new Error(`TTS 汉化卡图地址无效：${code}`);
    }
    counts[code] = (counts[code] ?? 0) + 1;
    card.GMNotes = `EasyLc:${deckId}:${code}`;
  }
  if (Object.entries(counts).some(([code, count]) => quantities[code] !== count)) {
    throw new Error('TTS 汉化卡组数量与构筑不一致。');
  }

  const config = { endpoint: endpoint.href, origin: endpoint.origin, prefix: `EasyLc:${deckId}:`, counts, total: cards.length };
  save.ObjectStates.push({
    Name: 'BlockSquare',
    Nickname: 'EasyLc 汉化同步',
    Description: '整副卡组放在桌面时可同步卡图。右键此方块，开局前检查并锁定，结束后解锁。',
    Transform: { posX: 3.5, posY: 1, posZ: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 0.55, scaleY: 0.2, scaleZ: 0.55 },
    ColorDiffuse: { r: 0.16, g: 0.43, b: 0.39 },
    LuaScript: `local config = JSON.decode(${JSON.stringify(JSON.stringify(config))})\n${syncScript}`,
  });
}
