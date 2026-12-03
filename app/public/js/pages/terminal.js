/* Terminal: rechtstreeks op je server (ook buiten thuis), met tabbladen, een shell in een container en snelle commando's.
 *
 * Plakken en kopiëren (waarom het vroeger niet werkte):
 *  - xterm.js maakte van Ctrl+V het stuurteken ^V en hield de toets tegen, zodat de browser nooit een plak-event gaf.
 *    Nu laten we Ctrl+V, Ctrl+Shift+V en Shift+Insert door naar de browser; die plakt in het verborgen tekstvak van
 *    xterm, en xterm stuurt het als "bracketed paste" door (meerdere regels worden dan niet regel per regel uitgevoerd).
 *  - De Plakken-knop gebruikte navigator.clipboard.readText(). Die bestaat enkel op https of localhost, niet op
 *    http://192.168.x.x:3000. Daar valt de knop nu terug op een klein venster waarin je zelf plakt (paste-event).
 *  - Ctrl+C kopieert als er tekst geselecteerd is (anders blijft het "stoppen"), Ctrl+Shift+C kopieert altijd.
 *  - Rechtsklik geeft het gewone menu van de browser met Kopiëren/Plakken.
 */
import { $, $$, esc, icon, api, fail, toast, debounce, isMobile, stepUp, menu, sheet, emptyState, ls, copyText, skel, errorBox, IS_TOUCH } from '../core.js';
import { app } from '../main.js';

let xtermLoaded = null;
export function loadXterm() {
  if (xtermLoaded) return xtermLoaded;
  const base = app.base;
  const add = (tag, attrs) => new Promise((res, rej) => { const el = document.createElement(tag); Object.assign(el, attrs); el.onload = res; el.onerror = () => rej(new Error('Terminal kon niet laden')); document.head.appendChild(el); });
  xtermLoaded = Promise.all([add('link', { rel: 'stylesheet', href: `${base}/vendor/xterm.css` }), add('script', { src: `${base}/vendor/xterm.js` }).then(() => add('script', { src: `${base}/vendor/xterm-fit.js` }))]).catch((e) => { xtermLoaded = null; throw e; });
  return xtermLoaded;
}
const THEME = { background: '#070914', foreground: '#DDE1FA', cursor: '#A5B4FC', cursorAccent: '#070914', selectionBackground: 'rgba(129,140,248,.42)', black: '#10132A', blue: '#818CF8', brightBlue: '#A5B4FC', cyan: '#38BDF8', brightCyan: '#7DD3FC', green: '#4ADE80', brightGreen: '#86EFAC', red: '#F87171', brightRed: '#FCA5A5', yellow: '#FCD34D', brightYellow: '#FDE68A', magenta: '#C4B5FD', brightMagenta: '#DDD6FE', white: '#E6E8FA', brightWhite: '#FFFFFF', brightBlack: '#6E76A8' };
const KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl', null], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['~', '~'], ['/', '/'], ['|', '|'], ['-', '-'], ['^C', '\x03']];

export default async function terminalPage(root, ctx) {
  ctx.layout('all', 'term');
  root.innerHTML = `<div class="term-page fill">
    <div class="top"><a class="iconbtn back" href="#/meer" aria-label="Terug">${icon('left')}</a><div class="ib hero">${icon('terminal')}</div><div class="grow"><h1>Terminal</h1><p class="desk-only">Rechtstreeks op je server – thuis en onderweg, zonder SSH-app</p></div>
      <div class="actions"><button class="btn icon keep" data-fs-down title="Tekst kleiner" aria-label="Tekst kleiner">${icon('minus', 'sm')}</button><button class="btn icon keep" data-fs-up title="Tekst groter" aria-label="Tekst groter">${icon('plus', 'sm')}</button><button class="btn desk-only" data-full>${icon('ext', 'sm')}Volledig scherm</button></div></div>
    <div data-tp class="term-page fill"></div></div>`;
  ctx.setFab(null, { hide: true });
  const panel = termPanel($('[data-tp]', root), { page: true, container: ctx.query.container || '' });
  $('[data-fs-up]', root).onclick = () => panel.fontSize(1);
  $('[data-fs-down]', root).onclick = () => panel.fontSize(-1);
  $('[data-full]', root).onclick = () => { const el = $('.term-wrap', root); if (el && el.requestFullscreen) el.requestFullscreen().catch(() => {}); };
  return panel.cleanup;
}

// Ook gebruikt door het tabblad Terminal op de serverpagina
export function termPanel(body, { page = false, container = '' } = {}) {
  let info = null, alive = true, ctrl = false, size = Number(ls.get('term-font', isMobile() ? 12.5 : 13.5)) || 13.5;
  const tabs = []; let cur = null, ro = null;
  if (!body.classList.contains('term-page')) body.classList.add('term-page');
  body.innerHTML = `<div class="card">${skel(3, { avatar: false })}</div>`;
  (async () => {
    try { info = await api('GET', '/api/terminal/info'); } catch (e) { body.innerHTML = errorBox('Terminal niet beschikbaar', e.message); return; }
    if (!alive) return;
    if (!info.available) { body.innerHTML = `<div class="card">${emptyState('terminal', 'Terminal is nog niet beschikbaar', 'Werk het paneel bij met de nieuwste versie: die bevat de terminal.')}</div>`; return; }
    const secure = location.protocol === 'https:';
    body.innerHTML = `
      <div class="term-conn"><div class="ib sm s">${icon('shield', 'sm')}</div><div class="grow small"><b>${secure ? 'Veilig verbonden (https)' : 'Verbonden via je thuisnetwerk'}</b> <span class="muted">· ${esc(location.host)} · als <b>${esc(info.user || 'rawend')}</b> · voor <code>sudo</code> typ je je serverwachtwoord · sluit na 30 min niets doen</span></div></div>
      <div class="term-layout">
        <div class="term-main" data-main><div class="card"><div class="row wrap"><div class="ib">${icon('terminal')}</div><div class="grow"><b>Klaar om te verbinden</b><div class="muted small">Je bevestigt eerst met Face ID, vingerafdruk of je code.</div></div><button class="btn pri" data-open>${icon(container ? 'box' : 'terminal', 'sm')}${container ? `Shell in ${esc(container)} openen` : 'Terminal openen'}</button></div></div></div>
        <aside class="term-side card" data-side>
          <h3>${icon('bolt')}Snelle commando's</h3><p class="sub">Eén tik = uitvoeren in het open tabblad</p>
          <div class="snips" data-snips></div>
          <button class="btn sm line block" data-edit-snips style="margin-top:8px">${icon('edit', 'sm')}Aanpassen</button>
          <div class="sec-title">Sneltoetsen</div>
          <ul class="rows small"><li><span>Plakken</span><b><span class="kbd">Ctrl</span> <span class="kbd">V</span></b></li><li><span>Kopiëren (met selectie)</span><b><span class="kbd">Ctrl</span> <span class="kbd">C</span></b></li><li><span>Altijd kopiëren</span><b><span class="kbd">Ctrl</span> <span class="kbd">Shift</span> <span class="kbd">C</span></b></li><li><span>Stoppen</span><b><span class="kbd">Ctrl</span> <span class="kbd">C</span></b></li></ul>
        </aside>
      </div>`;
    drawSnips();
    $('[data-open]', body).onclick = () => open(container && info.containers.includes(container) ? container : null);
    $('[data-edit-snips]', body).onclick = editSnips;
  })();

  function drawSnips() {
    const box = $('[data-snips]', body); if (!box) return;
    box.innerHTML = info.snippets.map((s, i) => `<button class="snip" data-s="${i}"><b>${esc(s.label)}</b><code>${esc(s.cmd)}</code></button>`).join('') || '<p class="muted small">Nog geen snelle commando\'s.</p>';
    box.onclick = (e) => { const b = e.target.closest('[data-s]'); if (!b) return; runSnip(info.snippets[Number(b.dataset.s)]); };
    const chips = $('[data-chips]', body);
    if (chips) { chips.innerHTML = info.snippets.map((s, i) => `<button data-s="${i}">${esc(s.label)}</button>`).join(''); chips.onclick = box.onclick; }
  }
  function runSnip(s) {
    if (!cur) { toast('Open eerst de terminal'); return; }
    send(cur, { t: 'i', d: `${s.cmd}\r` }); focusTerm();
  }
  function editSnips() {
    const rows = () => `<div class="col" data-rows>${info.snippets.map((s) => row(s)).join('')}</div><button class="btn sm line" data-add style="margin-top:8px">${icon('plus', 'sm')}Commando toevoegen</button>`;
    const row = (s = { label: '', cmd: '' }) => `<div class="snip-edit"><input data-l placeholder="Naam (bv. Logs van caddy)" value="${esc(s.label)}"><input data-c class="mono" placeholder="docker logs -f --tail 50 caddy" value="${esc(s.cmd)}"><button class="btn icon sm ghost" data-del aria-label="Verwijderen">${icon('trash', 'sm')}</button></div>`;
    const sh = sheet({ title: 'Snelle commando\'s', sub: 'Bewaard op je server, dus ook op je gsm', body: rows(), foot: '<button class="btn" data-close>Annuleren</button><button class="btn pri" data-ok>Bewaren</button>' });
    sh.body.addEventListener('click', (e) => {
      if (e.target.closest('[data-del]')) e.target.closest('.snip-edit').remove();
      if (e.target.closest('[data-add]')) { sh.$('[data-rows]').insertAdjacentHTML('beforeend', row()); sh.$('[data-rows] .snip-edit:last-child input').focus(); }
    });
    sh.$('[data-ok]').onclick = async () => {
      const list = sh.$$('.snip-edit').map((r) => ({ label: $('[data-l]', r).value, cmd: $('[data-c]', r).value }));
      try { info.snippets = await api('POST', '/api/terminal/snippets', { snippets: list }); drawSnips(); sh.close(); toast('Bewaard'); } catch (e) { fail(e); }
    };
  }

  // ---------------------------------------------------------------- kopiëren en plakken
  const focusTerm = () => { if (cur && cur.term) { try { cur.term.focus(); } catch { /* */ } } };
  function copySelection({ orScreen = false } = {}) {
    if (!cur) return false;
    let txt = cur.term.getSelection();
    if (!txt && orScreen) { // niets geselecteerd (gsm): wat er op het scherm staat
      const b = cur.term.buffer.active; const lines = [];
      for (let i = b.viewportY; i < b.viewportY + cur.term.rows; i++) { const l = b.getLine(i); if (l) lines.push(l.translateToString(true)); }
      txt = lines.join('\n').replace(/\n+$/, '');
      if (txt) { copyText(txt, 'Scherm gekopieerd'); return true; }
    }
    if (!txt) { toast('Selecteer eerst tekst (slepen met de muis)'); return false; }
    copyText(txt, 'Gekopieerd'); cur.term.clearSelection(); return true;
  }
  async function pasteFromClipboard() {
    if (!cur) { toast('Open eerst de terminal'); return; }
    // de Clipboard API werkt enkel op https/localhost; op http://192.168.x.x valt ze weg
    if (navigator.clipboard && navigator.clipboard.readText && window.isSecureContext) {
      try { const t = await navigator.clipboard.readText(); if (t) { cur.term.paste(t); focusTerm(); return; } toast('Je klembord is leeg'); return; } catch { /* geweigerd: vensterje gebruiken */ }
    }
    pasteSheet();
  }
  function pasteSheet() {
    const t = cur;
    const sh = sheet({ title: 'Plakken in de terminal', sub: IS_TOUCH ? 'Houd lang ingedrukt in het vak en kies Plakken' : 'Druk Ctrl+V in het vak (of rechtsklik → Plakken)', size: 'paste-sheet',
      body: '<textarea data-pt placeholder="Plak hier…" spellcheck="false" autocomplete="off" autocapitalize="off" autofocus></textarea><p class="small muted" style="margin-top:6px">Meerdere regels worden in één keer geplakt, niet regel per regel uitgevoerd.</p>',
      foot: '<button class="btn" data-close>Annuleren</button><button class="btn pri" data-go>Plakken</button>' });
    sh.box.classList.add('paste-sheet');
    const ta = sh.$('[data-pt]');
    const go = (text) => { if (!text) return; sh.close(); setTimeout(() => { t.term.paste(text); focusTerm(); }, 60); };
    ta.addEventListener('paste', (e) => { const text = e.clipboardData && e.clipboardData.getData('text/plain'); if (text) { e.preventDefault(); go(text); } });
    sh.$('[data-go]').onclick = () => go(ta.value);
    setTimeout(() => ta.focus(), 80);
  }
  function keyHandler(t) {
    return (ev) => {
      if (ev.type !== 'keydown') return true;
      const k = (ev.key || '').toLowerCase(); const mod = ev.ctrlKey || ev.metaKey;
      // plakken: niet als ^V naar de shell sturen, maar de browser laten plakken (paste-event → bracketed paste)
      if ((mod && k === 'v') || (ev.shiftKey && ev.key === 'Insert')) return false;
      // kopiëren: Ctrl+Shift+C altijd, Ctrl+C enkel als er iets geselecteerd is (anders blijft het "stoppen")
      if ((mod && ev.shiftKey && k === 'c') || (ev.ctrlKey && ev.key === 'Insert') || (mod && k === 'c' && t.term.hasSelection())) { ev.preventDefault(); copySelection(); return false; }
      // sommige toetsenborden (gsm, schermtoetsenbord) geven geen keyCode mee: Ctrl+letter dan zelf omzetten (Ctrl+C = stoppen)
      if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && (!ev.keyCode || ev.keyCode === 229) && /^[a-z]$/i.test(ev.key)) { ev.preventDefault(); send(t, { t: 'i', d: String.fromCharCode(ev.key.toUpperCase().charCodeAt(0) - 64) }); return false; }
      return true;
    };
  }

  async function open(container) {
    if (!(await stepUp(container ? `een shell openen in ${container}` : 'de terminal openen'))) return;
    try { await loadXterm(); } catch (e) { fail(e); return; }
    if (!alive) return;
    const main = $('[data-main]', body);
    if (!$('.term-wrap', main)) {
      main.innerHTML = `<div class="term-wrap"><div class="term-bar" role="tablist" aria-label="Sessies"><div class="tabs" data-tabs></div><button class="tab add" data-add aria-label="Nieuw tabblad">${icon('plus', 'xs')}</button><div class="r"><span data-st class="desk-only"></span><button class="btn sm ghost" data-copy title="Kopiëren (Ctrl+Shift+C)">${icon('copy', 'sm')}<span class="desk-only">Kopiëren</span></button><button class="btn sm ghost" data-paste title="Plakken (Ctrl+V)">${icon('paste', 'sm')}<span class="desk-only">Plakken</span></button><button class="btn sm ghost" data-re title="Opnieuw verbinden">${icon('refresh', 'sm')}<span class="desk-only">Opnieuw</span></button></div></div>
        <div class="term-views" data-views></div>
        <div class="term-chips" data-chips></div>
        <div class="term-keys" role="toolbar" aria-label="Extra toetsen"><button class="acc" data-k="paste" aria-label="Plakken">${icon('paste', 'sm')}Plakken</button><button class="acc" data-k="copy" aria-label="Kopiëren">${icon('copy', 'sm')}Kopiëren</button><span class="sepk"></span>${KEYS.map(([l]) => `<button data-k="${esc(l)}">${esc(l)}</button>`).join('')}</div></div>`;
      drawSnips();
      $('[data-add]', main).onclick = (e) => menu(e.currentTarget, [{ label: `Server (${info.user || 'rawend'})`, icon: 'server', onClick: () => open(null) }, '-', ...info.containers.map((c) => ({ label: `Container: ${c}`, icon: 'box', onClick: () => open(c) }))]);
      $('[data-re]', main).onclick = () => { if (!cur) return; if (cur.ws) cur.ws.close(); cur.term.reset(); connect(cur); };
      $('[data-paste]', main).onclick = pasteFromClipboard;
      $('[data-copy]', main).onclick = () => { copySelection({ orScreen: true }); focusTerm(); };
      // toetsen onderaan: de focus blijft in de terminal (anders klapt het toetsenbord van de gsm dicht)
      const keys = $('.term-keys', main);
      keys.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
      keys.addEventListener('click', (e) => {
        const k = e.target.closest('[data-k]'); if (!k || !cur) return; e.preventDefault();
        const name = k.dataset.k;
        if (name === 'paste') { pasteFromClipboard(); return; }
        if (name === 'copy') { copySelection({ orScreen: true }); focusTerm(); return; }
        if (name === 'Ctrl') { ctrl = !ctrl; k.classList.toggle('on', ctrl); focusTerm(); return; }
        const def = KEYS.find((x) => x[0] === name); send(cur, { t: 'i', d: def ? def[1] : name }); focusTerm();
      });
      ro = new ResizeObserver(debounce(() => { if (cur) try { cur.fit.fit(); } catch { /* */ } }, 60)); ro.observe($('[data-views]', main));
    }
    const t = { id: Math.random().toString(36).slice(2), container, title: container || location.hostname.replace(/^www\./, '').split('.')[0] || 'server' };
    t.el = document.createElement('div'); t.el.className = 'term'; $('[data-views]', main).appendChild(t.el);
    t.term = new window.Terminal({ fontFamily: 'ui-monospace, "Cascadia Code", "SF Mono", Consolas, monospace', fontSize: size, cursorBlink: true, scrollback: 5000, theme: THEME, rightClickSelectsWord: false, allowProposedApi: false });
    t.fit = new window.FitAddon.FitAddon(); t.term.loadAddon(t.fit);
    t.term.attachCustomKeyEventHandler(keyHandler(t));
    tabs.push(t); select(t);
    t.term.open(t.el); t.fit.fit(); t.term.focus();
    t.term.onData((d) => { if (ctrl && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64); ctrl = false; $('[data-k="Ctrl"]', body)?.classList.remove('on'); } send(t, { t: 'i', d }); });
    t.term.onResize(({ cols, rows }) => send(t, { t: 'r', c: cols, r: rows }));
    connect(t);
  }
  function drawTabs() {
    const box = $('[data-tabs]', body); if (!box) return;
    box.innerHTML = tabs.map((t) => `<span class="tab ${t === cur ? 'on' : ''}" role="tab" aria-selected="${t === cur}" data-t="${t.id}" tabindex="0">${icon(t.container ? 'box' : 'terminal', 'xs')}${esc(t.title)}<span class="dotc ${t.state || ''}"></span><button class="x" data-close-t="${t.id}" aria-label="Tabblad sluiten">${icon('x', 'xs')}</button></span>`).join('');
    box.onclick = (e) => {
      const c = e.target.closest('[data-close-t]'); if (c) { e.stopPropagation(); close(tabs.find((t) => t.id === c.dataset.closeT)); return; }
      const tb = e.target.closest('[data-t]'); if (tb) select(tabs.find((t) => t.id === tb.dataset.t));
    };
  }
  function select(t) {
    cur = t; for (const x of tabs) x.el.style.display = x === t ? '' : 'none';
    drawTabs(); status();
    if (t.term) setTimeout(() => { try { t.fit.fit(); t.term.focus(); } catch { /* */ } }, 0);
  }
  function close(t) {
    if (!t) return; if (t.ws) t.ws.close(); t.term.dispose(); t.el.remove();
    tabs.splice(tabs.indexOf(t), 1);
    if (tabs.length) select(tabs[tabs.length - 1]); else { cur = null; drawTabs(); status(); }
  }
  function status() {
    const st = $('[data-st]', body); if (!st) return;
    const s = cur ? cur.state : '';
    st.textContent = !cur ? 'geen sessie' : s === 'up' ? 'verbonden' : s === 'down' ? 'gesloten' : 'verbinden…';
    st.style.color = s === 'up' ? '#7DD3FC' : '#A9AED2';
  }
  function send(t, o) { if (t && t.ws && t.ws.readyState === 1) t.ws.send(JSON.stringify(o)); }
  function connect(t) {
    t.state = ''; drawTabs(); status();
    const q = `cols=${t.term.cols}&rows=${t.term.rows}${t.container ? `&container=${encodeURIComponent(t.container)}` : ''}`;
    t.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal?${q}`);
    t.ws.onopen = () => { t.state = 'up'; drawTabs(); status(); };
    t.ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.t === 'o') t.term.write(m.d); else if (m.t === 'x') t.term.write('\r\n\x1b[90m[sessie gesloten]\x1b[0m\r\n'); };
    t.ws.onclose = (e) => { t.state = 'down'; drawTabs(); status(); if (e.code === 1006 && alive) t.term.write('\r\n\x1b[37mVerbinding kon niet gemaakt worden. Bevestig opnieuw en klik op Opnieuw.\x1b[0m\r\n'); };
  }
  function fontSize(d) {
    size = Math.max(9, Math.min(22, size + d)); ls.set('term-font', size);
    for (const t of tabs) { t.term.options.fontSize = size; try { t.fit.fit(); } catch { /* */ } }
  }
  // gsm: als het toetsenbord opengaat, krimpt het zichtbare deel – de terminal past zich aan
  const vv = window.visualViewport;
  const onVV = () => { if (!isMobile() || !vv) return; document.documentElement.style.setProperty('--app-h', `${Math.round(vv.height)}px`); if (cur) try { cur.fit.fit(); } catch { /* */ } };
  if (vv) vv.addEventListener('resize', onVV);
  const cleanup = () => { alive = false; for (const t of tabs) { if (t.ws) t.ws.close(); t.term.dispose(); } if (ro) ro.disconnect(); if (vv) vv.removeEventListener('resize', onVV); document.documentElement.style.removeProperty('--app-h'); };
  return { cleanup, fontSize, page, paste: pasteFromClipboard };
}
