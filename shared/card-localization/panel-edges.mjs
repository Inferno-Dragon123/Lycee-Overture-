function median(a, b, c) {
  return a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
}

function separatedPeak(scores, from, to, threshold, margin) {
  if (from > to) return;
  let best = from;
  for (let y = from + 1; y <= to; y++) {
    if (scores[y] > scores[best]) best = y;
  }
  if (!(scores[best] >= threshold)) return;
  for (let y = from; y <= to; y++) {
    if (Math.abs(y - best) > 5 && scores[y] >= scores[best] - margin) return;
  }
  return best;
}

function returnsToArtwork(data, info, x, width, y, lightness) {
  const { width: stride, channels } = info;
  let matches = 0;
  for (let column = 0; column < width; column++) {
    const index = y * width + column;
    if (lightness[index - width] - lightness[index - 4 * width] < 24) continue;
    const above = ((y - 4) * stride + x + column) * channels;
    const below = ((y + 3) * stride + x + column) * channels;
    const difference = Math.abs(data[above] - data[below]) + Math.abs(data[above + 1] - data[below + 1])
      + Math.abs(data[above + 2] - data[below + 2]);
    if (difference <= 18) matches++;
  }
  return matches >= width * .75;
}

export function findPanelEdges({ data, info }, { left, right, scanFrom, bottom }, hasHand) {
  // The left tip of the character frame overlaps the stats ornament.
  const width = right - left - 19;
  const lightness = new Uint8Array(bottom * width);
  const pale = new Uint8Array(lightness.length);
  const red = hasHand && new Int16Array(lightness.length);
  for (let y = scanFrom; y < bottom; y++) {
    let offset = (y * info.width + left + 16) * info.channels;
    for (let i = y * width; i < (y + 1) * width; i++, offset += info.channels) {
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      lightness[i] = (r + g + b) / 3;
      const low = Math.min(r, g, b);
      pale[i] = Number(low >= 145 && Math.max(r, g, b) - low <= 58);
      if (red) red[i] = r - Math.max(g, b);
    }
  }

  const first = scanFrom + 5;
  const last = bottom - 5;
  const edgeScores = new Float32Array(bottom);
  const dividerScores = hasHand && new Float32Array(bottom);
  const stripeStarts = hasHand && new Float32Array(bottom);
  let redTail = 0;
  if (red) {
    for (let i = (bottom - 4) * width; i < (bottom - 3) * width; i++) redTail += Number(red[i] >= 15);
  }
  for (let y = first; y <= last; y++) {
    let contrast = 0, immediate = 0, sustained = 0, dark = 0, neutral = 0;
    let tintChange = 0, redPanel = 0, stripe = 0, brightening = 0;
    for (let i = y * width; i < (y + 1) * width; i++) {
      const before = lightness[i - width];
      const enter = lightness[i];
      const next = lightness[i + width];
      contrast += Number(before - Math.min(enter, next) >= 39);
      immediate += Number(before - enter >= 32);
      sustained += Number(before - lightness[i + 3 * width] >= 27);
      dark += Number(Math.max(enter, next) < 155);
      neutral += pale[i - width];
      if (!red) continue;
      const previousRed = median(red[i - 5 * width], red[i - 4 * width], red[i - 3 * width]);
      const presentRed = median(red[i], red[i + width], red[i + 2 * width]);
      tintChange += Number(presentRed >= 22 && presentRed - previousRed >= 17);
      redPanel += Number(red[i] >= 20 && presentRed >= 22);
      stripe += Number(before - Math.min(enter, next) >= 30);
      brightening += Number(enter - lightness[i - 2 * width] >= 31);
    }
    // A frame edge spans the panel and darkens into it for several rows.
    edgeScores[y] = (.45 * contrast + .29 * immediate + .19 * sustained + .07 * dark) / width
      * (.50 + .50 * neutral / width);
    if (edgeScores[y] >= .68 && returnsToArtwork(data, info, left + 16, width, y, lightness)) edgeScores[y] = 0;
    if (!red) continue;
    stripeStarts[y] = brightening / width;
    // Avoid accepting a red patch in the artwork or a brief transition within the hand text.
    if (redPanel >= width * .58 && redTail >= width * .55) {
      dividerScores[y] = (.55 * tintChange + .20 * redPanel + .15 * stripe
        + .10 * Math.max(stripeStarts[y - 1], stripeStarts[y - 2])) / width;
    }
  }

  const handTop = dividerScores && separatedPeak(dividerScores, first + 8, last, .70, .13);
  let divider;
  if (handTop) {
    let start = handTop;
    for (let y = handTop - 3; y < handTop; y++) {
      if (stripeStarts[y] >= .65) {
        start = y;
        break;
      }
    }
    divider = { start, end: handTop };
  }
  // A tint separator is itself a bright edge, so search for the top strictly above it.
  const top = separatedPeak(edgeScores, first, divider ? divider.start - 8 : last, .68, .13);
  return { top, divider };
}
