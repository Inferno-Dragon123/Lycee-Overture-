import { basicAbilityTerms, readBracket } from '../../shared/domain/basic-abilities.ts';
import { specialAbilityTerms } from '../../shared/domain/special-abilities.ts';
import type { Card } from '../../shared/domain/catalog.ts';

const specialHeadings = new Map(specialAbilityTerms.flatMap(term => [
  [term.label, term.value], [term.japanese, term.value],
] as const));
specialHeadings.set('COST能力', 'cost');
const normalizeBrackets = (text: string) => text.replaceAll('［', '[').replaceAll('］', ']');

function effectLines(text: string) {
  const lines = text.split(/\r\n|\n|\r/u).map(raw => ({
    text: raw.trim().replace(/\t+/gu, ' '),
    nested: /^[ \t]*\u3000/u.test(raw),
  }));
  const firstPrinted = lines.findIndex(line => /^初出\s*[:：]/u.test(line.text));
  return (firstPrinted === -1 ? lines : lines.slice(0, firstPrinted)).filter(line => line.text);
}

export function sourceEffectIdentity(text: string) {
  return effectLines(text).map(line => line.text).join('').replace(/\s+/gu, '');
}

export function variantEffectReview(base: Pick<Card, 'category' | 'textJa'>, variant: Pick<Card, 'category' | 'textJa'>) {
  if (base.category !== variant.category) return 'different-category';
  const left = sourceEffectIdentity(base.textJa);
  const right = sourceEffectIdentity(variant.textJa);
  if (!left || !right) return 'missing-source-effect';
  if (left !== right) return 'different-source-effect';
  return null;
}

export function localizedEffectBlocks(text: string) {
  const regular: { text: string; tone: 'base' | 'body' }[] = [];
  const hand: { text: string; tone: 'body' }[] = [];
  const lines = effectLines(text);

  if (lines.length) {
    const original = lines[0]!.text;
    const brackets = normalizeBrackets(original);
    let offset = 0;
    let next = 0;
    while (true) {
      const block = readBracket(brackets, next);
      const name = block?.content.split(/[:：]/u, 1)[0]?.trim();
      if (!block || !basicAbilityTerms.some(term => term.label === name || term.japanese === name)) break;
      offset = block.end;
      next = offset + /^\s*/u.exec(brackets.slice(offset))![0].length;
    }
    if (offset) {
      regular.push({ text: original.slice(0, offset), tone: 'base' });
      lines[0] = { text: original.slice(offset).trimStart(), nested: false };
    }
  }

  let inHand = false;
  for (const { text: line, nested } of lines) {
    if (!line) continue;
    const heading = specialHeadings.get(readBracket(normalizeBrackets(line), 0)?.content ?? '');
    if (heading && !nested) inHand = heading === 'hand';
    (inHand ? hand : regular).push({ text: line, tone: 'body' });
  }
  return { regular, hand };
}

export function localizedRenditionBlocks(card: Card, base?: Card): ReturnType<typeof localizedEffectBlocks> & { ruleless?: true } {
  const source = base ?? card;
  if (source.textZh.trimStart().startsWith('-') && typeof source.textJa === 'string'
    && sourceEffectIdentity(source.textZh) === '-' && sourceEffectIdentity(source.textJa) === '-') {
    return { regular: [], hand: [], ruleless: true };
  }
  return localizedEffectBlocks(source.textZh);
}
