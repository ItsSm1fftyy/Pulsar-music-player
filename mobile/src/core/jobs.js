// Очередь фоновых задач (загрузки, импорт плейлистов, поиск текстов).
// Одновременно выполняется не больше limitFn() задач, остальные ждут.

export class Cancelled extends Error {
  constructor() { super('Отменено'); }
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
    this._cancel = false;
    this.ts = Date.now();
  }

  cancelled() { return this._cancel; }

  check() { if (this._cancel) throw new Cancelled(); }

  view() {
    return { id: this.id, kind: this.kind, title: this.title, state: this.state, progress: this.progress, stage: this.stage,
      error: this.error, playlist: this.meta.playlist ?? null, sc_id: this.meta.sc_id ?? null,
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
        if (!this.running && !this.queue.length && this.onIdle) this.onIdle();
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
      else {
        job.state = 'error';
        job.error = (e && e.message) || String(e);
        if (!e || !e.expected) console.warn('Задача завершилась с ошибкой:', job.title, e);
      }
    }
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
