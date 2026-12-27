// Очередь фоновых задач (загрузки, импорт плейлистов, поиск текстов).
// Одновременно выполняется не больше limitFn() задач, остальные ждут.
import { T } from '../i18n/index.js';

const NET_RETRIES = [10, 30, 60];

export class Cancelled extends Error {
  constructor() { super(T('Отменено')); }
}

class Job {
  constructor(id, kind, title, fn, meta) {
    this.id = id;
    this.kind = kind;
    this.title = title;
    this.fn = fn;
    this.meta = meta || {};
    this.state = 'queued';   // queued, running, done, error, cancelled
    this.progress = 0;       // 0..1, null — неизвестно
    this.stage = '';
    this.error = '';
    this.result = null;
    this.netTries = 0;
    this._cancel = false;
    this.ts = Date.now();
  }

  cancelled() { return this._cancel; }

  check() { if (this._cancel) throw new Cancelled(); }

  view() {
    return { id: this.id, kind: this.kind, title: this.title, state: this.state, progress: this.progress, stage: this.stage,
      error: this.error, playlist: this.meta.playlist ?? null, sc_id: this.meta.sc_id ?? null, dupe: !!this.meta.dupe, missing: this.meta.missing || 0,
      track: Number.isInteger(this.result) ? this.result : null };
  }
}

export class Jobs {
  constructor(limitFn) {
    this.limitFn = limitFn;
    this.queue = [];
    this.items = new Map();
    this.running = 0;
    this.nextId = 1;
    this.waiting = 0;     // задачи, которые ждут повтора после сбоя сети
    this.netDelays = NET_RETRIES;   // паузы перед повторами, с (в проверках короче)
    this.onIdle = null;   // вызывается, когда все задачи закончились
  }

  add(kind, title, fn, meta = {}) {
    const job = new Job(this.nextId++, kind, title, fn, meta);
    this.items.set(job.id, job);
    this.queue.push(job);
    this._trim();
    this._pump();
    return job;
  }

  _limit() { return Math.max(1, Math.min(4, this.limitFn() || 1)); }

  _trim() {
    const done = [...this.items.values()].filter((j) => ['done', 'error', 'cancelled'].includes(j.state));
    for (const j of done.slice(0, -40)) this.items.delete(j.id);
  }

  _pump() {
    while (this.running < this._limit() && this.queue.length) {
      const job = this.queue.shift();
      if (job.cancelled()) { job.state = 'cancelled'; continue; }
      this.running += 1;
      this._run(job).finally(() => {
        this.running -= 1;
        this._pump();
        if (!this.running && !this.queue.length && !this.waiting && this.onIdle) this.onIdle();
      });
    }
  }

  async _run(job) {
    job.state = 'running';
    try {
      job.result = await job.fn(job);
      job.state = job.cancelled() ? 'cancelled' : 'done';
      job.progress = 1;
    } catch (e) {
      if (e instanceof Cancelled) job.state = 'cancelled';
      else if (e && e.net && job.kind !== 'import' && job.netTries < this.netDelays.length && !job._cancel) this._later(job);
      else {
        job.state = 'error';
        job.error = (e && e.message) || String(e);
        if (!e || !e.expected) console.warn('Задача завершилась с ошибкой:', job.title, e);
      }
    }
  }

  // Пропала сеть (телефон уснул, сменил Wi-Fi): ставим задачу обратно в очередь через 10, 30, 60 с
  _later(job) {
    const sec = this.netDelays[job.netTries++];
    job.state = 'queued'; job.progress = 0; job.stage = T('Нет связи, повторю через {0} с', sec);
    this.waiting += 1;
    setTimeout(() => {
      this.waiting -= 1;
      if (job._cancel) { job.state = 'cancelled'; return; }
      job.stage = '';
      this.queue.push(job);
      this._pump();
    }, sec * 1000);
  }

  // кнопка «Повторить» у задачи с ошибкой
  retry(id) {
    const job = this.items.get(id);
    if (!job || job.state !== 'error') return false;
    Object.assign(job, { state: 'queued', error: '', stage: '', progress: 0, netTries: 0, _cancel: false });
    this.queue.push(job);
    this._pump();
    return true;
  }

  cancel(id = null) {
    for (const j of this.items.values()) {
      if (id !== null && id !== undefined && j.id !== id) continue;
      if (j.state === 'queued') {
        j.state = 'cancelled';
        j._cancel = true;
        this.queue = this.queue.filter((x) => x !== j);
      } else if (j.state === 'running') j._cancel = true;
    }
  }

  clearFinished() {
    for (const j of [...this.items.values()]) if (['done', 'error', 'cancelled'].includes(j.state)) this.items.delete(j.id);
  }

  active() { return [...this.items.values()].filter((j) => j.state === 'queued' || j.state === 'running').length; }

  views() { return [...this.items.values()].map((j) => j.view()); }

  // для проверок: дождаться, пока все задачи закончатся
  async idle(timeoutMs = 60000) {
    const end = Date.now() + timeoutMs;
    while (this.active() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    return !this.active();
  }
}
