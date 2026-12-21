// Окно «Текст песни»: какой текст подобран, выбор другого варианта из LRCLIB и подгонка таймкодов под версию трека.
import { get, post, patch } from './api.js';
import { S, updateTrack, refresh } from './store.js';
import { h, icon, fmtTime, toast, bus } from './util.js';
import { modal } from './ui.js';
import * as lyrics from './lyrics.js';
import { t as T, DS } from './i18n.js';

const isCur = (t) => S.cur && S.cur.id === t.id;
const scaleOf = (t) => { const v = Number(t.lyr_scale); return v > 0.4 && v < 2.5 ? v : 1; };

export function open(t, preset) {
  const info = h('div', { class: 'lv-info' });
  const scaleBox = h('div', { class: 'lv-scale' });
  const list = h('div', { class: 'lv-list' });
  const q = h('input', { type: 'text', placeholder: T('Название и исполнитель или ссылка на текст из LRCLIB'), spellcheck: 'false' });
  const go = h('button', { class: 'btn sm', type: 'button', html: icon('search') + T('Искать') });
  const isLink = (s) => /^\s*(https?:\/\/|(www\.)?lrclib\.net\b)/i.test(s);
  const paintGo = () => { go.innerHTML = isLink(q.value) ? icon('link') + T('Загрузить') : icon('search') + T('Искать'); };
  const status = h('div', { class: 'lv-status' });

  const paintInfo = () => {
    const rec = t.lyr_dur || 0, dd = rec ? (t.duration || 0) - rec : 0;
    // filter: replaceChildren(null) вставляет слово «null»
    info.replaceChildren(...[
      h('div', {}, h('span', { class: 'k' }, T('Сейчас')), h('b', {}, t.lyrics === 'synced' || t.lyrics === 'plain' ? (t.lyr_match === 'вручную' ? T('вручную') : t.lyr_match || T('без названия')) : T('текста нет'))),
      t.lyrics === 'synced' || t.lyrics === 'plain' ? h('div', {}, h('span', { class: 'k' }, T('Тайминги')), t.lyrics === 'synced' ? T('есть, строки идут под музыку') : T('нет, прокрутка приблизительная')) : null,
      rec ? h('div', {}, h('span', { class: 'k' }, T('Длительность')), T('трек {a}, текст рассчитан на {b}', { a: fmtTime(t.duration), b: fmtTime(rec) }),
        Math.abs(dd) > 3 && Math.abs(scaleOf(t) - 1) < 0.02 ? h('span', { class: 'warn' }, T(' (разница {n} с: возможно, другая версия)', { n: Math.abs(Math.round(dd)) })) : null) : null].filter(Boolean));
  };

  const apply = async (v) => {
    v = Math.round(Math.min(2, Math.max(0.5, v)) * 10000) / 10000;
    if (isCur(t)) lyrics.setScale(v);
    else { updateTrack(t.id, { lyr_scale: v }, false); await patch('/api/tracks/' + t.id, { lyr_scale: v }); }
    paintScale();
  };
  const paintScale = () => {
    scaleBox.replaceChildren();
    if (t.lyrics !== 'synced') return;
    const k = scaleOf(t), rec = t.lyr_dur || 0, dur = t.duration || 0;
    const txt = Math.abs(k - 1) < 0.0005 ? T('без изменений') : `×${k.toFixed(3).replace('.', DS)} (${T(k < 1 ? 'строки идут раньше: трек быстрее на {n}%' : 'строки идут позже: трек медленнее на {n}%', { n: Math.abs(Math.round((1 / k - 1) * 100)) })})`;
    scaleBox.append(
      h('div', { class: 'lv-h' }, T('Подгонка таймкодов')),
      h('p', {}, T('Нужна, если текст «убегает» или отстаёт всё сильнее к концу трека. Так бывает у speed up и slowed версий, а также у ремастеров. Обычный сдвиг на пол-секунды делается кнопками − и + на экране «Сейчас играет».')),
      h('div', { class: 'lv-row' }, h('span', { class: 'k' }, T('Масштаб')), h('b', {}, txt)),
      h('div', { class: 'lv-btns' },
        rec && dur ? h('button', { class: 'btn sm primary', type: 'button', onclick: () => apply(dur / rec), title: T('Растянуть таймкоды так, чтобы последняя строка пришлась на конец трека') }, T('Подогнать под длительность трека')) : null,
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(scaleOf(t) / 1.01) }, '−1%'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(scaleOf(t) * 1.01) }, '+1%'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(1) }, T('Сбросить'))));
  };

  // Одноимённых записей бывает десяток, а отмечена «Выбран» только одна: выбранная в этом окне,
  // а если окно только открыли — самая близкая по длительности. Остальные можно попробовать.
  let chosen = null;
  const currentOf = (items, current) => {
    const named = items.filter((c) => current && current === `${c.artist} – ${c.title}` + (c.source && c.source !== 'LRCLIB' ? ` (${c.source})` : ''));
    const far = (c) => Math.abs(c.duration - (t.lyr_dur || 0));
    return named.find((c) => c.id === chosen) || named.sort((a, b) => far(a) - far(b))[0] || null;
  };

  const pick = async (c, btn) => {
    btn.disabled = true;
    try {
      if (isCur(t)) await lyrics.useCandidate(c);
      else {
        const r = await post('/api/lyrics/' + t.id + '/use', { id: c.id, artist: c.artist, title: c.title, duration: c.duration });
        lyrics.invalidate(t.id); updateTrack(t.id, { lyrics: r.kind }, false); await refresh();
        Object.assign(t, S.byId.get(t.id) || {});
      }
      Object.assign(t, S.byId.get(t.id) || {});
      chosen = c.id;
      const now = S.byId.get(t.id) || t;
      toast(now.lyrics === 'synced' ? T('Текст выбран, синхронизация включена') : T('Текст выбран (без таймингов)'), 'ok');
      paintInfo(); paintScale(); search(isLink(q.value) ? '' : q.value.trim());
      bus.emit('library');
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };

  const show = (items, current, head) => {
    status.textContent = head;
    const cur = currentOf(items, current);
    list.replaceChildren(...items.map((c) => {
      const same = c === cur;
      const dd = c.dd == null ? '' : c.dd <= 2 ? T('длительность совпадает') : T('длительность отличается на {n} с', { n: Math.round(c.dd) });
      const b = h('button', { class: 'btn sm' + (c.ok && !same ? ' primary' : ''), type: 'button', onclick: () => pick(c, b) }, same ? T('Выбран') : T('Выбрать'));
      if (same) b.disabled = true;
      return h('div', { class: 'lv-item' + (same ? ' cur' : '') },
        h('div', { class: 't' }, h('b', {}, c.title), h('span', {}, c.artist + (c.album ? ' · ' + c.album : ''))),
        h('div', { class: 'm' }, h('span', { class: 'chip src' }, c.source || 'LRCLIB'), c.synced == null ? null : h('span', { class: 'chip' + (c.synced ? ' on' : '') }, c.synced ? T('с таймингами') : T('без таймингов')), h('span', {}, fmtTime(c.duration) + (dd ? ' · ' + dd : ''))), b);
    }));
  };

  const search = async (query) => {
    status.textContent = T('Ищу…'); list.replaceChildren();
    try {
      const d = await get(`/api/lyrics/${t.id}/candidates${query ? '?q=' + encodeURIComponent(query) : ''}`);
      show(d.items, d.current, d.items.length ? (query ? T('Результаты поиска') : T('Подходящие варианты, лучшие сверху')) : (query ? T('Ничего не нашлось. Попробуйте другое название.') : T('Похожих записей не нашлось. Введите название и исполнителя в поле выше.')));
    } catch (e) { status.textContent = e.message; }
  };

  // Ссылка вместо названия: одна запись применяется сразу, ссылка поиска даёт список
  const byLink = async (url) => {
    status.textContent = T('Загружаю по ссылке…'); list.replaceChildren(); go.disabled = true;
    try {
      const r = await lyrics.loadByLink(t, url);
      Object.assign(t, S.byId.get(t.id) || {});
      if (r.applied) {
        toast(T('Текст загружен: ') + r.match, 'ok');
        q.value = ''; paintGo(); paintInfo(); paintScale(); search('');
      } else show(r.items, t.lyr_match, T('Результаты по ссылке'));
    } catch (e) { status.textContent = e.message; toast(e.message, 'err'); }
    go.disabled = false;
  };
  const run = () => { const v = q.value.trim(); if (isLink(v)) byLink(v); else search(v); };
  go.addEventListener('click', run);
  q.addEventListener('input', paintGo);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });

  paintInfo(); paintScale();
  modal({ title: T('Текст песни: версия'), wide: true,
    body: [h('div', { class: 'lv-track' }, `${t.title}${t.artist ? ' — ' + t.artist : ''}`), info, scaleBox,
      h('div', { class: 'lv-h' }, T('Другой вариант текста')), h('div', { class: 'lv-search' }, q, go), status, list],
    actions: [{ label: T('Закрыть'), primary: true }] });
  if (preset && preset.items) show(preset.items, t.lyr_match, T('Результаты по ссылке')); else search('');
}
