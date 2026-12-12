// Окно «Текст песни»: какой текст подобран, выбор другого варианта из LRCLIB и подгонка таймкодов под версию трека.
import { get, post, patch } from './api.js';
import { S, updateTrack, refresh } from './store.js';
import { h, icon, fmtTime, toast, bus } from './util.js';
import { modal } from './ui.js';
import * as lyrics from './lyrics.js';

const isCur = (t) => S.cur && S.cur.id === t.id;
const scaleOf = (t) => { const v = Number(t.lyr_scale); return v > 0.4 && v < 2.5 ? v : 1; };

export function open(t, preset) {
  const info = h('div', { class: 'lv-info' });
  const scaleBox = h('div', { class: 'lv-scale' });
  const list = h('div', { class: 'lv-list' });
  const q = h('input', { type: 'text', placeholder: 'Название и исполнитель или ссылка на текст из LRCLIB', spellcheck: 'false' });
  const go = h('button', { class: 'btn sm', type: 'button', html: icon('search') + 'Искать' });
  const isLink = (s) => /^\s*(https?:\/\/|(www\.)?lrclib\.net\b)/i.test(s);
  const paintGo = () => { go.innerHTML = isLink(q.value) ? icon('link') + 'Загрузить' : icon('search') + 'Искать'; };
  const status = h('div', { class: 'lv-status' });

  const paintInfo = () => {
    const rec = t.lyr_dur || 0, dd = rec ? (t.duration || 0) - rec : 0;
    info.replaceChildren(
      h('div', {}, h('span', { class: 'k' }, 'Сейчас'), h('b', {}, t.lyrics === 'synced' || t.lyrics === 'plain' ? (t.lyr_match || 'без названия') : 'текста нет')),
      t.lyrics === 'synced' || t.lyrics === 'plain' ? h('div', {}, h('span', { class: 'k' }, 'Тайминги'), t.lyrics === 'synced' ? 'есть, строки идут под музыку' : 'нет, прокрутка приблизительная') : null,
      rec ? h('div', {}, h('span', { class: 'k' }, 'Длительность'), `трек ${fmtTime(t.duration)}, текст рассчитан на ${fmtTime(rec)}`,
        Math.abs(dd) > 3 && Math.abs(scaleOf(t) - 1) < 0.02 ? h('span', { class: 'warn' }, ` (разница ${Math.abs(Math.round(dd))} с: возможно, другая версия)`) : null) : null);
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
    const txt = Math.abs(k - 1) < 0.0005 ? 'без изменений' : `×${k.toFixed(3).replace('.', ',')} (${k < 1 ? 'строки идут раньше' : 'строки идут позже'}: трек ${k < 1 ? 'быстрее' : 'медленнее'} на ${Math.abs(Math.round((1 / k - 1) * 100))}%)`;
    scaleBox.append(
      h('div', { class: 'lv-h' }, 'Подгонка таймкодов'),
      h('p', {}, 'Нужна, если текст «убегает» или отстаёт всё сильнее к концу трека. Так бывает у speed up и slowed версий, а также у ремастеров. Обычный сдвиг на пол-секунды делается кнопками − и + на экране «Сейчас играет».'),
      h('div', { class: 'lv-row' }, h('span', { class: 'k' }, 'Масштаб'), h('b', {}, txt)),
      h('div', { class: 'lv-btns' },
        rec && dur ? h('button', { class: 'btn sm primary', type: 'button', onclick: () => apply(dur / rec), title: 'Растянуть таймкоды так, чтобы последняя строка пришлась на конец трека' }, 'Подогнать под длительность трека') : null,
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(scaleOf(t) / 1.01) }, '−1%'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(scaleOf(t) * 1.01) }, '+1%'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => apply(1) }, 'Сбросить')));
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
      const now = S.byId.get(t.id) || t;
      toast(now.lyrics === 'synced' ? 'Текст выбран, синхронизация включена' : 'Текст выбран (без таймингов)', 'ok');
      paintInfo(); paintScale(); search(isLink(q.value) ? '' : q.value.trim());
      bus.emit('library');
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };

  const show = (items, current, head) => {
    status.textContent = head;
    list.replaceChildren(...items.map((c) => {
      const same = current && (current === `${c.artist} – ${c.title}` || current === `${c.artist} – ${c.title} (${c.source})`);
      const dd = c.dd == null ? '' : c.dd <= 2 ? 'длительность совпадает' : `длительность отличается на ${Math.round(c.dd)} с`;
      const b = h('button', { class: 'btn sm' + (c.ok && !same ? ' primary' : ''), type: 'button', onclick: () => pick(c, b) }, same ? 'Выбран' : 'Выбрать');
      if (same) b.disabled = true;
      return h('div', { class: 'lv-item' + (same ? ' cur' : '') },
        h('div', { class: 't' }, h('b', {}, c.title), h('span', {}, c.artist + (c.album ? ' · ' + c.album : ''))),
        h('div', { class: 'm' }, h('span', { class: 'chip src' }, c.source || 'LRCLIB'), c.synced == null ? null : h('span', { class: 'chip' + (c.synced ? ' on' : '') }, c.synced ? 'с таймингами' : 'без таймингов'), h('span', {}, fmtTime(c.duration) + (dd ? ' · ' + dd : ''))), b);
    }));
  };

  const search = async (query) => {
    status.textContent = 'Ищу…'; list.replaceChildren();
    try {
      const d = await get(`/api/lyrics/${t.id}/candidates${query ? '?q=' + encodeURIComponent(query) : ''}`);
      show(d.items, d.current, d.items.length ? (query ? 'Результаты поиска' : 'Подходящие варианты, лучшие сверху') : (query ? 'Ничего не нашлось. Попробуйте другое название.' : 'Похожих записей не нашлось. Введите название и исполнителя в поле выше.'));
    } catch (e) { status.textContent = e.message; }
  };

  // Ссылка вместо названия: одна запись применяется сразу, ссылка поиска даёт список
  const byLink = async (url) => {
    status.textContent = 'Загружаю по ссылке…'; list.replaceChildren(); go.disabled = true;
    try {
      const r = await lyrics.loadByLink(t, url);
      Object.assign(t, S.byId.get(t.id) || {});
      if (r.applied) {
        toast('Текст загружен: ' + r.match, 'ok');
        q.value = ''; paintGo(); paintInfo(); paintScale(); search('');
      } else show(r.items, t.lyr_match, 'Результаты по ссылке');
    } catch (e) { status.textContent = e.message; toast(e.message, 'err'); }
    go.disabled = false;
  };
  const run = () => { const v = q.value.trim(); if (isLink(v)) byLink(v); else search(v); };
  go.addEventListener('click', run);
  q.addEventListener('input', paintGo);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });

  paintInfo(); paintScale();
  modal({ title: 'Текст песни: версия', wide: true,
    body: [h('div', { class: 'lv-track' }, `${t.title}${t.artist ? ' — ' + t.artist : ''}`), info, scaleBox,
      h('div', { class: 'lv-h' }, 'Другой вариант текста'), h('div', { class: 'lv-search' }, q, go), status, list],
    actions: [{ label: 'Закрыть', primary: true }] });
  if (preset && preset.items) show(preset.items, t.lyr_match, 'Результаты по ссылке'); else search('');
}
