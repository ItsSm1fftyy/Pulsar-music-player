// Меню, диалоги.
import { h, icon, $ } from './util.js';
import { t as T } from './i18n.js';

// ---- контекстное меню
let openMenu = null, scrim = null;
const phone = matchMedia('(max-width: 760px)');
export function closeMenu() {
  if (openMenu) { openMenu.remove(); openMenu = null; }
  if (scrim) { scrim.remove(); scrim = null; }
}
export function menu(x, y, items) {
  closeMenu();
  const el = h('div', { class: 'menu glass', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) el.append(h('hr'));
    else if (it.head) el.append(h('div', { class: 'sub' }, it.head));
    else el.append(h('button', { class: it.danger ? 'danger' : '', role: 'menuitem', html: (it.icon ? icon(it.icon) : '') + '<span></span>', onclick: () => { closeMenu(); it.run(); } }));
    if (!it.sep && !it.head) el.lastChild.lastChild.textContent = it.label;
  }
  if (phone.matches) {
    el.classList.add('sheet');
    scrim = h('div', { class: 'menu-scrim' });
    scrim.addEventListener('click', closeMenu);
    document.body.append(scrim, el);
    openMenu = el;
    return;
  }
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  if (r.height > innerHeight - 16) { el.style.maxHeight = innerHeight - 16 + 'px'; el.style.overflowY = 'auto'; }
  openMenu = el;
  setTimeout(() => {
    const off = (e) => { if (!el.contains(e.target)) { closeMenu(); cleanup(); } };
    const esc = (e) => { if (e.key === 'Escape') { closeMenu(); cleanup(); } };
    const cleanup = () => { document.removeEventListener('mousedown', off, true); document.removeEventListener('keydown', esc, true); window.removeEventListener('blur', closeMenu); };
    document.addEventListener('mousedown', off, true); document.addEventListener('keydown', esc, true); window.addEventListener('blur', closeMenu, { once: true });
  });
}
export function menuAt(btn, items) { const r = btn.getBoundingClientRect(); menu(r.left, r.bottom + 6, items); }

// ---- модальные окна
let detach = null;  // снять обработчики открытого окна
export function closeModal() { const root = $('#modal-root'); root.classList.remove('open'); root.textContent = ''; if (detach) detach(); detach = null; }
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const root = $('#modal-root');
  closeModal();  // окно поверх окна: у прежнего остались бы обработчики Esc и нажатия мимо
  const m = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' }, h('h2', {}, title), h('div', { class: 'body' }, body));
  const foot = h('div', { class: 'foot' });
  const btns = {};
  actions.forEach((a, i) => {
    const b = h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), onclick: async () => {
      if (a.run) { b.disabled = true; try { const keep = await a.run(b, btns); if (keep === false) { b.disabled = false; return; } } catch (e) { b.disabled = false; throw e; } }
      close();
    } }, a.label);
    btns[a.id || i] = b; foot.append(b);
  });
  if (actions.length) m.append(foot);
  root.append(m);
  root.classList.add('open');
  // действие могло открыть следующее окно: тогда закрывать уже нечего
  const close = () => { if (m.isConnected) closeModal(); onClose && onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const onBg = (e) => { if (e.target === root) close(); };
  document.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', onBg);
  detach = () => { document.removeEventListener('keydown', onKey, true); root.removeEventListener('mousedown', onBg); };
  const first = m.querySelector('input,textarea');
  if (first) setTimeout(() => first.focus(), 60);
  return { close, el: m, btns };
}

export function confirmBox(title, text, okLabel = T('Да'), danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    modal({ title, body: h('p', {}, text), onClose: () => fin(false), actions: [
      { label: T('Отмена') }, { label: okLabel, primary: !danger, danger, run: () => fin(true) }] });
  });
}

export function promptBox(title, label, value = '', okLabel = T('Сохранить')) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    const inp = h('input', { type: 'text', value, spellcheck: 'false' });
    const submit = () => { const v = inp.value.trim(); if (!v) return false; fin(v); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (submit() !== false) { $('#modal-root .btn.primary').click(); } } });
    modal({ title, body: h('label', { class: 'field' }, label, inp), onClose: () => fin(null), actions: [
      { label: T('Отмена') }, { label: okLabel, primary: true, run: submit }] });
    inp.select();
  });
}
