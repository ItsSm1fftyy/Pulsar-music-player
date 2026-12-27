// Фоновые задачи: опрос сервера, плашка «Загрузки», уведомления об итогах.
// Опрос идёт только пока есть работа, в простое интерфейс ничего не запрашивает.
import { get, post } from './api.js';
import { S, refresh } from './store.js';
import { $, h, icon, bus, toast, plural } from './util.js';
import * as covers from './covers.js';
import { t as T } from './i18n.js';

let polling = false, poke = false, first = true, lastActive = 0, okCount = 0;
const seen = new Set();

export function startPolling() {
  if (polling) { poke = true; return; }
  polling = true;
  tick();
}

async function tick() {
  let d;
  try { d = await get('/api/jobs'); } catch (e) { polling = false; return; }
  S.jobs = d.jobs; S.jobsActive = d.active;
  announce(d);
  if (d.rev !== S.rev) { try { await refresh(); covers.run(); } catch (e) { /* повторим на следующем круге */ } }
  paint();
  bus.emit('jobs');
  if (d.active > 0 || poke) { poke = false; setTimeout(tick, document.hidden ? 2500 : 900); }
  else polling = false;
}

function announce(d) {
  for (const j of d.jobs) {
    if (seen.has(j.id + j.state)) continue;
    if (j.state === 'done' || j.state === 'error' || j.state === 'cancelled') seen.add(j.id + j.state);
    if (first) continue;  // старые задачи после перезагрузки страницы не пересказываем
    if (j.state === 'error') toast(`${j.title}: ${j.error}`, 'err', 8000);
    else if (j.state === 'done' && j.kind === 'download' && !j.dupe) okCount += 1;
    else if (j.state === 'done' && j.kind === 'import' && j.missing) toast(T('{title}: не нашлось {n}. Список внизу плейлиста.', { title: j.title, n: `${j.missing} ${plural(j.missing, 'трек', 'трека', 'треков')}` }), '', 8000);
  }
  first = false;
  if (d.active === 0 && lastActive > 0 && okCount > 0) {
    toast(okCount === 1 ? T('Трек добавлен в библиотеку') : T('Добавлено {n}', { n: `${okCount} ${plural(okCount, 'трек', 'трека', 'треков')}` }), 'ok');
    okCount = 0;
  }
  lastActive = d.active;
}

const STATE = { queued: T('В очереди'), cancelled: T('Отменено') };

function paint() {
  const btn = $('#jobs-btn'), n = S.jobsActive;
  btn.classList.toggle('busy', n > 0);
  $('#jobs-label').textContent = n > 0 ? T('Загрузки: {n}', { n }) : T('Загрузки');
  if (!$('#jobs-pop').classList.contains('open')) return;
  const list = $('#j-list');
  const jobs = S.jobs.slice().reverse();
  const act = jobs.filter((j) => j.state === 'queued' || j.state === 'running');
  const rest = jobs.filter((j) => !(j.state === 'queued' || j.state === 'running'));
  if (!jobs.length) { list.replaceChildren(h('div', { class: 'j-empty' }, T('Здесь появятся загрузки и поиск текстов.'))); return; }
  list.replaceChildren(...[...act, ...rest].slice(0, 60).map((j) => {
    const live = j.state === 'queued' || j.state === 'running';
    const text = j.state === 'error' ? j.error : (STATE[j.state] || j.stage || (j.state === 'done' ? T('Готово') : T('Выполняется')));
    const pct = j.progress == null ? null : Math.round(j.progress * 100);
    return h('div', { class: 'job ' + j.state },
      h('div', { class: 'j-top' }, h('b', { title: j.title }, j.title),
        live ? h('button', { class: 'icon-btn sm', 'aria-label': T('Отменить'), title: T('Отменить'), html: icon('close'), onclick: () => cancel(j.id) })
          : j.state === 'error' && j.kind !== 'import' ? h('button', { class: 'icon-btn sm', 'aria-label': T('Повторить'), title: T('Повторить'), html: icon('refresh'), onclick: () => retry(j.id) }) : null),
      h('div', { class: 'j-st' }, j.state === 'running' && pct != null && j.kind === 'download' ? `${text} ${pct}%` : text),
      j.state === 'running' ? h('div', { class: 'bar' + (pct == null ? ' ind' : ''), style: pct == null ? null : { '--p': pct + '%' } }, h('i')) : null);
  }));
}

async function retry(id) { try { await post('/api/jobs/retry', { id }); } catch (e) { toast(e.message, 'err'); } startPolling(); }
async function cancel(id) { try { await post('/api/jobs/cancel', id == null ? {} : { id }); } catch (e) { toast(e.message, 'err'); } startPolling(); }

export function closeJobs() { $('#jobs-pop').classList.remove('open'); }
export function toggleJobs(force) {
  const pop = $('#jobs-pop');
  const open = force == null ? !pop.classList.contains('open') : force;
  pop.classList.toggle('open', open);
  if (open) { startPolling(); paint(); }
}

export function initJobs() {
  $('#jobs-btn').addEventListener('click', () => toggleJobs());
  $('#jobs-clear').addEventListener('click', async () => { try { await post('/api/jobs/clear'); } catch (e) { /* */ } startPolling(); });
  $('#jobs-cancel').addEventListener('click', () => cancel(null));
}
