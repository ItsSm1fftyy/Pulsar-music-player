// SequenceMatcher(None, a, b).ratio() из Python difflib — точный перенос, чтобы тексты
// подбирались по тем же правилам и с теми же оценками, что и в версии для ПК.
// Строки сравниваются по символам Юникода (как в Python), а не по половинкам суррогатных пар.

function b2jOf(b) {
  const b2j = new Map();
  b.forEach((ch, i) => { const l = b2j.get(ch); if (l) l.push(i); else b2j.set(ch, [i]); });
  const n = b.length;
  if (n >= 200) {   // autojunk: слишком частые символы не учитываются, как в Python
    const ntest = Math.floor(n / 100) + 1;
    for (const [ch, idx] of [...b2j]) if (idx.length > ntest) b2j.delete(ch);
  }
  return b2j;
}

function longestMatch(a, b, b2j, alo, ahi, blo, bhi) {
  let besti = alo, bestj = blo, bestsize = 0;
  let j2len = new Map();
  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map();
    for (const j of b2j.get(a[i]) || []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) || 0) + 1;
      newj2len.set(j, k);
      if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
    }
    j2len = newj2len;
  }
  // isjunk=None: «мусора» нет, поэтому совпадение расширяется по любым равным символам,
  // в том числе по «популярным», которые autojunk убрал из b2j
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
  while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
  return [besti, bestj, bestsize];
}

function matchingBlocks(a, b) {
  const b2j = b2jOf(b);
  const queue = [[0, a.length, 0, b.length]];
  const blocks = [];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longestMatch(a, b, b2j, alo, ahi, blo, bhi);
    if (k) {
      blocks.push([i, j, k]);
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return blocks;
}

export function ratio(sa, sb) {
  const a = Array.from(sa), b = Array.from(sb);
  const total = a.length + b.length;
  if (!total) return 1;
  const matches = matchingBlocks(a, b).reduce((s, [, , k]) => s + k, 0);
  return (2 * matches) / total;
}
