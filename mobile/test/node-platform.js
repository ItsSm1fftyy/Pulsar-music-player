// Платформа для проверок в Node: файлы в обычной папке, сеть через fetch.
import fs from 'node:fs/promises';
import path from 'node:path';
import { NetError } from '../src/core/platform.js';

export function nodePlatform(root) {
  const abs = (rel) => path.join(root, ...rel.split('/'));
  const files = {
    async read(rel) { try { return new Uint8Array(await fs.readFile(abs(rel))); } catch (e) { return null; } },
    async readText(rel) { try { return await fs.readFile(abs(rel), 'utf8'); } catch (e) { return null; } },
    async write(rel, data) { await fs.mkdir(path.dirname(abs(rel)), { recursive: true }); await fs.writeFile(abs(rel), data); },
    async append(rel, data) { await fs.appendFile(abs(rel), data); },
    async remove(rel) { await fs.rm(abs(rel), { force: true }); },
    async rename(a, b) { await fs.rename(abs(a), abs(b)); },
    async exists(rel) { try { await fs.access(abs(rel)); return true; } catch (e) { return false; } },
    async size(rel) { try { return (await fs.stat(abs(rel))).size; } catch (e) { return -1; } },
    async list(dir) { try { return await fs.readdir(abs(dir)); } catch (e) { return []; } },
    async mkdir(dir) { await fs.mkdir(abs(dir), { recursive: true }); },
    async rmdir(dir) { await fs.rm(abs(dir), { recursive: true, force: true }); },
  };
  const http = {
    async request({ url, method = 'GET', headers = {}, json, type = 'text', timeout = 25000 }) {
      let r;
      try { r = await fetch(url, { method, headers, body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(timeout), redirect: 'follow' }); } catch (e) { throw new NetError(e.message); }
      const h = {};
      r.headers.forEach((v, k) => { h[k.toLowerCase()] = v; });
      let data;
      if (type === 'bytes') data = new Uint8Array(await r.arrayBuffer());
      else {
        data = await r.text();
        if (type === 'json') { try { data = JSON.parse(data); } catch (e) { /* оставляем текст */ } }
      }
      return { status: r.status, headers: h, data, url: r.url };
    },
  };
  return { fs: files, http, mediaUrl: (rel) => 'media://' + rel };
}
