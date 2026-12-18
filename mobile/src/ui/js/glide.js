// Подложка выбранного пункта, которая переезжает к новому пункту, а не гаснет и появляется заново.
// host должен быть позиционирован (position: relative). Подложка лежит первой, под пунктами.
// Если список перерисовали целиком (replaceChildren), подложка возвращается на прежнее место и уже оттуда едет к новому.
export function glide(host, rect, instant = false) {
  if (!host) return;
  let p = host._glide;
  if (!p) { p = document.createElement('i'); p.className = 'glide off'; p.setAttribute('aria-hidden', 'true'); host._glide = p; }
  const fresh = p.parentNode !== host;
  if (fresh) host.prepend(p);
  if (!rect || !rect.w || !rect.h) { p.classList.add('off'); return; }
  const tf = `translate(${Math.round(rect.x)}px, ${Math.round(rect.y)}px)`, w = Math.round(rect.w) + 'px', ht = Math.round(rect.h) + 'px';
  if (p.style.transform === tf && p.style.width === w && p.style.height === ht && !p.classList.contains('off')) return;
  const jump = instant || p.classList.contains('off') || !p.style.width;
  if (jump) p.classList.add('jump');
  else if (fresh) void p.offsetWidth;  // зафиксировать старое положение, иначе браузер не увидит, откуда ехать
  p.classList.remove('off');
  p.style.transform = tf; p.style.width = w; p.style.height = ht;
  if (jump) { void p.offsetWidth; p.classList.remove('jump'); }
}
export const rectOf = (el) => el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null;
