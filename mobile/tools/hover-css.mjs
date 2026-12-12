// На сенсорном экране :hover «залипает» после касания: кнопка остаётся подсвеченной, пока не нажмёшь в другом месте.
// Поэтому при сборке каждое правило с :hover переносится в @media (hover: hover) — подсветка остаётся только у мыши.
// Порядок правил сохраняется, остальной CSS не меняется.

function skip(css, i) {  // конец комментария или строки, которые начинаются в i, иначе -1
  if (css[i] === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); return e < 0 ? css.length : e + 2; }
  if (css[i] === '"' || css[i] === "'") {
    const q = css[i];
    let j = i + 1;
    while (j < css.length && css[j] !== q) { if (css[j] === '\\') j++; j++; }
    return j + 1;
  }
  return -1;
}

function closing(css, open) {
  let depth = 0;
  for (let i = open; i < css.length;) {
    const s = skip(css, i);
    if (s >= 0) { i = s; continue; }
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return i;
    i++;
  }
  throw new Error('hover-css: непарная фигурная скобка');
}

function selectors(prelude) {  // список селекторов через запятую, запятые внутри :is(...) и [..] не делят
  const out = [];
  let depth = 0, start = 0;
  for (let k = 0; k < prelude.length; k++) {
    const c = prelude[k];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(prelude.slice(start, k)); start = k + 1; }
  }
  out.push(prelude.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function rule(prelude, body) {
  if (!prelude.includes(':hover')) return `${prelude}{${body}}`;
  const all = selectors(prelude);
  const hover = all.filter((s) => s.includes(':hover')), rest = all.filter((s) => !s.includes(':hover'));
  return (rest.length ? `${rest.join(', ')} {${body}}` : '') + `@media (hover: hover) { ${hover.join(', ')} {${body}} }`;
}

export function hoverOnly(css) {
  let out = '', i = 0;
  while (i < css.length) {
    const s = skip(css, i);
    if (s >= 0) { out += css.slice(i, s); i = s; continue; }
    if (/\s/.test(css[i])) { out += css[i++]; continue; }
    let j = i;
    while (j < css.length) {
      const s2 = skip(css, j);
      if (s2 >= 0) { j = s2; continue; }
      if (css[j] === '{' || css[j] === ';') break;
      j++;
    }
    if (j >= css.length) { out += css.slice(i); break; }
    if (css[j] === ';') { out += css.slice(i, j + 1); i = j + 1; continue; }
    const end = closing(css, j);
    const prelude = css.slice(i, j), body = css.slice(j + 1, end), head = prelude.trim();
    if (/^@(media|supports|container|layer)\b/i.test(head)) out += `${prelude}{${hoverOnly(body)}}`;
    else if (head.startsWith('@')) out += css.slice(i, end + 1);   // @font-face, @keyframes, @property — как есть
    else out += rule(prelude, body);
    i = end + 1;
  }
  return out;
}
