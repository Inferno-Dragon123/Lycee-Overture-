export function splitIconTags(text, pack, nested = false) {
  if (!pack) return [{ text }];

  const parts = [];
  let cursor = 0;
  const tags = nested ? /\[[^\[\]\r\n]+\]/gu : /\[[^\]\r\n]+\]/gu;
  for (const match of text.matchAll(tags)) {
    const [tag] = match;
    const body = tag.slice(1, -1);
    const alias = Object.hasOwn(pack.aliases, body) ? pack.aliases[body] : body;
    const normalized = alias.replaceAll('星', pack.aliases['星'] ?? '星');
    const attributes = /^[宙日無月花雪]+$/u.test(normalized);
    const labels = attributes ? [...normalized].map(value => `[${value}]`) : [`[${alias}]`];
    if (!labels.every(label => Object.hasOwn(pack.items, label))) continue;

    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index) });
    parts.push({ icons: labels });
    cursor = match.index + tag.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}
