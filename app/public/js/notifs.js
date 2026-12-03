/* Meldingen in het paneel: lijst, wegklikken (kruisje of vegen op de gsm), alles gelezen, alles wissen.
   Alles wordt op de server bewaard, dus weggeklikt blijft weg – ook na herladen en op je andere toestellen. */
import { $, $$, esc, icon, api, fail, toast, dayLabel, hm, ago, removeAnimated, swipeAway, isMobile, confirmSheet, skel } from './core.js';
import * as Live from './live.js';

let list = null; let loading = null; const subs = new Set(); let started = false;
const emit = () => { for (const fn of subs) { try { fn(list || []); } catch (e) { console.error(e); } } };
export function onChange(fn) { subs.add(fn); if (list) fn(list); return () => subs.delete(fn); }
export const all = () => list || [];
export const unread = () => (list || []).filter((n) => !n.read).length;
export async function load() {
  if (loading) return loading;
  loading = (async () => { try { list = await api('GET', '/api/notifications'); emit(); } catch { /* offline: laatst bekende */ } finally { loading = null; } })();
  return loading;
}
let liveT = null;
export function start() {
  if (started) return; started = true;
  load();
  Live.on('notifications', () => { clearTimeout(liveT); liveT = setTimeout(load, 250); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}

// ---------------------------------------------------------------- acties
export async function dismiss(id) {
  list = (list || []).filter((n) => n.id !== id); emit();
  try { await api('DELETE', `/api/notifications/${encodeURIComponent(id)}`); } catch (e) { fail(e); load(); }
}
export async function markRead(ids) {
  let changed = false;
  for (const n of list || []) if ((!ids || ids.includes(n.id)) && !n.read) { n.read = true; changed = true; }
  if (!changed) return; emit();
  try { await api('POST', '/api/notifications/read', ids ? { ids } : {}); } catch (e) { fail(e); load(); }
}
export async function clearAll() {
  if (!(list || []).length) return;
  if (!(await confirmSheet('Alle meldingen wissen? Dit geldt ook op je andere toestellen.', { title: 'Alles wissen?', ok: 'Alles wissen', danger: true }))) return;
  const old = list; list = []; emit();
  try { await api('DELETE', '/api/notifications'); toast('Alle meldingen gewist', { icon: 'tick' }); } catch (e) { list = old; emit(); fail(e); }
}

// ---------------------------------------------------------------- lijst tekenen (dashboard en paneel delen dit)
const lvl = (n) => (n.level === 'error' ? 'l-error' : n.level === 'warn' ? 'l-warn' : n.level === 'ok' ? 'l-ok' : '');
function itemHtml(n) {
  const when = Date.now() - n.at < 86400e3 ? ago(n.at) : `${dayLabel(n.at)} ${hm(n.at)}`;
  return `<div class="nitem ${n.read ? '' : 'unread'} ${lvl(n)}" data-nid="${esc(n.id)}" role="listitem">
    <span class="nd" aria-hidden="true"></span>
    <a class="nt" href="${esc(n.url && n.url !== '/' ? n.url.replace(/^\/(?=#)/, '') : '#/')}" data-nopen style="color:inherit;text-decoration:none"><b>${esc(n.title)}</b>${n.body ? `<small>${esc(n.body)}</small>` : ''}<span class="when">${esc(when)}</span></a>
    <button class="nx" data-nx aria-label="Melding wegdoen" title="Wegdoen">${icon('x', 'sm')}</button></div>`;
}
export function emptyHtml() { return `<div class="empty sm"><div class="ei">${icon('bell')}</div><b>Geen meldingen</b><div class="small">Alles rustig op je server.</div></div>`; }
// tekent de lijst in el en houdt hem live bij; geeft een opruimfunctie terug
export function mountList(el, { limit = 50, onCount } = {}) {
  let first = true;
  const draw = () => {
    if (!list) { el.innerHTML = skel(3); return; }
    const items = list.slice(0, limit);
    if (onCount) onCount(list.length, unread());
    if (!items.length) { el.innerHTML = emptyHtml(); return; }
    // enkel opnieuw tekenen wat veranderd is, zodat animaties niet haperen
    const have = new Map($$('[data-nid]', el).map((x) => [x.dataset.nid, x]));
    if (!have.size) el.innerHTML = '';
    const wrap = el.querySelector('.ncenter-list') || (() => { el.innerHTML = '<div class="ncenter-list" role="list"></div>'; return el.firstChild; })();
    const keep = new Set(items.map((n) => n.id));
    for (const [id, node] of have) if (!keep.has(id)) node.remove();
    items.forEach((n, i) => {
      let node = have.get(n.id);
      const html = itemHtml(n);
      if (!node || node.dataset.sig !== `${n.read}`) { const t = document.createElement('template'); t.innerHTML = html.trim(); const nn = t.content.firstElementChild; nn.dataset.sig = `${n.read}`; if (!first && !node) nn.classList.add('rise'); if (node) node.replaceWith(nn); node = nn; bindItem(node); }
      if (wrap.children[i] !== node) wrap.insertBefore(node, wrap.children[i] || null);
    });
    first = false;
  };
  const bindItem = (node) => {
    const id = node.dataset.nid;
    $('[data-nx]', node).onclick = (e) => { e.preventDefault(); e.stopPropagation(); removeAnimated(node, () => dismiss(id)); };
    $('[data-nopen]', node).onclick = () => { markRead([id]); closePanel(); };
    if (matchMedia('(pointer: coarse)').matches) swipeAway(node, () => { node.remove(); dismiss(id); });
  };
  draw();
  const off = onChange(draw);
  return () => off();
}

// ---------------------------------------------------------------- zwevend paneel (bel in de zijbalk / op het overzicht)
let panel = null;
export function closePanel() {
  if (!panel) return; const p = panel; panel = null;
  p.off(); document.removeEventListener('pointerdown', p.outside, true); document.removeEventListener('keydown', p.esc);
  p.el.classList.add('out'); setTimeout(() => p.el.remove(), 150);
}
export function openPanel(anchor) {
  if (panel) { closePanel(); return; }
  const el = document.createElement('section');
  el.className = 'npanel'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Meldingen');
  el.innerHTML = `<div class="ncenter-head"><h2>Meldingen</h2><button class="btn sm ghost" data-allread>${icon('tick', 'sm')}Alles gelezen</button><button class="btn sm ghost" data-clear>${icon('trash', 'sm')}Alles wissen</button></div><div data-list class="ncenter-list-wrap" style="min-height:0;overflow-y:auto;overscroll-behavior:contain"></div>`;
  document.body.appendChild(el);
  if (!isMobile() && anchor) {
    const r = anchor.getBoundingClientRect();
    el.style.left = `${Math.min(innerWidth - el.offsetWidth - 12, Math.max(12, r.left))}px`;
    el.style.top = `${Math.min(innerHeight - 200, r.bottom + 8)}px`;
  }
  const off = mountList($('[data-list]', el), { limit: 60, onCount: (n, u) => { $('[data-allread]', el).disabled = !u; $('[data-clear]', el).disabled = !n; } });
  $('[data-allread]', el).onclick = () => markRead();
  $('[data-clear]', el).onclick = async () => { await clearAll(); };
  const outside = (e) => { if (!el.contains(e.target) && !(anchor && anchor.contains(e.target)) && !e.target.closest('dialog')) closePanel(); };
  const esc2 = (e) => { if (e.key === 'Escape') closePanel(); };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  document.addEventListener('keydown', esc2);
  panel = { el, off, outside, esc: esc2 };
  load();
}
