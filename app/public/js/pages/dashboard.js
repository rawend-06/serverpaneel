/* Overzicht: je server als levende kern in het midden met je meldingen eronder, links en rechts de widgets die je zelf kiest.
   Op laptop past alles op één scherm; op de gsm staan de widgets in tabbladen en scrolt enkel de binnenkant. */
import { $, $$, esc, icon, api, toast, fail, hm, sod, addDays, until, greet, fmtBytes, fmtUptime, dayLabel, debounce, evColors, ls, bus, isMobile, speedTxt, mbsTxt, measuredAt, infoTip, skel, errorBox, countUp, removeAnimated } from '../core.js';
import * as Live from '../live.js';
import * as Notifs from '../notifs.js';
import { pushState, enablePush } from '../main.js';
import { openEvent } from './agenda.js';
import { editTask } from './tasks.js';

// widgetbibliotheek: [id, titel, uitleg, icoon]
const LIB = [
  ['printer', 'Printer', 'Status, toner en meteen afdrukken', 'printer'],
  ['internet', 'Internet', 'Snelheidstest tegenover je abonnement, en je kabel', 'wifi'],
  ['sites', 'Websites', 'Status en reactietijd van je sites', 'globe'],
  ['containers', 'Containers', 'Wat draait er, met herstartknop', 'box'],
  ['today', 'Vandaag', 'Je afspraken van vandaag', 'cal'],
  ['tasks', 'Taken', 'Afvinken zonder de pagina te openen', 'tasks'],
  ['actions', 'Snel doen', 'Uploaden, terminal, afdrukken…', 'bolt'],
  ['net', 'Netwerk live', 'Huidig verkeer in MB/s (niet je maximale snelheid)', 'activity'],
  ['energy', 'Energie', 'Verbruik nu en wat het kost', 'bolt'],
  ['security', 'Beveiliging', 'Firewall en wat er tegengehouden werd', 'shield'],
  ['devices', 'Apparaten', 'Pc of NAS aanzetten (Wake-on-LAN)', 'power'],
  ['disks', 'Schijven', 'Opslag per schijf', 'disk'],
  ['countdown', 'Aftellen', 'Examens, vakanties, deadlines', 'flag'],
  ['note', 'Snelle notitie', 'Kladblok dat vanzelf bewaart', 'note'],
  ['speed', 'Snelheidstest', 'Internetsnelheid van je server', 'speed'],
];
const DEFAULT = ['sites', 'internet', 'today', 'printer', 'tasks', 'actions'];
const MAX = 6;
const ACTIONS = [['Afdrukken', 'printer', '#/printer'], ['Site uploaden', 'upload', '#/sites?nieuw=1'], ['Terminal', 'terminal', '#/terminal'], ['Onderhoud', 'wrench', '#/server?tab=onderhoud'], ['Bestanden', 'folder', '#/bestanden'], ['Pc aanzetten', 'power', '#/apparaten']];
const nl = (n, d = 1) => Number(n || 0).toLocaleString('nl-BE', { minimumFractionDigits: d, maximumFractionDigits: d });
const RING = (r) => 2 * Math.PI * r;
const COL = { cpu: '#818CF8', mem: '#38BDF8', temp: '#2DD4BF', disk: '#C4B5FD', warn: '#F59E0B', bad: '#F87171' };

export default async function dashboard(root, ctx) {
  const st = ctx.app.settings || {};
  let chosen = ((st.dashboard && st.dashboard.widgets) || DEFAULT).filter((k) => LIB.some((l) => l[0] === k)).slice(0, MAX);
  // de printer-widget één keer aanbieden aan wie zijn overzicht al aangepast had
  if (st.dashboard && st.dashboard.widgets && !st.dashboard.printerOffered) { if (!chosen.includes('printer') && chosen.length < MAX) chosen.splice(Math.min(3, chosen.length), 0, 'printer'); saveDash({ printerOffered: true }); }
  let editing = false, tab = ls.get('dash-tab', 'alerts');
  const unsubs = [], timers = [];
  const hist = { rx: [], tx: [] };
  let lastStats = null, overview = null;
  let containerList = null, taskData = null, quickNote = null;
  const name = esc(st.name || 'Rawend');
  ctx.layout('desk', 'dash');

  root.innerHTML = `<div class="d3">
    <div class="d2-head-m"><div class="grow"><h1>${greet()}, ${name}</h1><p data-clock-m>&nbsp;</p></div>
      <button class="iconbtn" data-bell aria-label="Meldingen">${icon('bell')}<span class="pip hidden" data-badge="notif"></span></button>
      <button class="iconbtn" data-search aria-label="Zoeken">${icon('search')}</button><button class="iconbtn" data-edit aria-label="Overzicht aanpassen">${icon('layout')}</button></div>
    <div data-promo></div>
    <div class="d3-head">
      <div class="d3-hi"><p class="d3-date" data-clock>&nbsp;</p><h1>${greet()}, ${name}.</h1><p class="d3-sub" data-chips>Je server wordt uitgelezen…</p></div>
      <section class="att3" aria-label="Vraagt aandacht" data-att><span class="skel" style="height:32px;border-radius:12px"></span></section>
      <div class="d3-btns"><a class="btn" href="#/printer">${icon('printer', 'sm')}Afdrukken</a><a class="btn pri" href="#/sites?nieuw=1">${icon('upload', 'sm')}Site uploaden</a><button class="btn icon" data-edit3 aria-label="Overzicht aanpassen" title="Overzicht aanpassen">${icon('layout', 'sm')}</button></div>
    </div>
    <div class="d2-tabs" role="tablist" aria-label="Widgets" data-tabs></div>
    <div class="d3-main" data-main>
      <div class="d3-center">
        <section class="core3" aria-label="Je server live">
          <div class="core3-tl"><span class="lv"><i></i>LIVE</span><b data-host>${esc((ctx.app.overview && ctx.app.overview.server && ctx.app.overview.server.name) || 'jouwserver')}</b><small data-hostsub>&nbsp;</small></div>
          <div class="core3-tr"><small>INTERNET NU</small><b class="num"><span class="dn">↓</span> <span data-cdown>–</span> <em>MB/s</em></b><span class="num"><span class="up">↑</span> <span data-cup>–</span> <em>MB/s</em></span></div>
          <svg class="core3-svg" viewBox="0 0 640 640" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Je server in het midden, met ringen voor processor, geheugen, temperatuur en opslag, en je websites eromheen">
            <defs>
              <radialGradient id="cg-glow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#6366F1" stop-opacity=".55"/><stop offset="60%" stop-color="#6366F1" stop-opacity=".08"/><stop offset="100%" stop-color="#6366F1" stop-opacity="0"/></radialGradient>
              <radialGradient id="cg-core" cx="40%" cy="35%" r="70%"><stop offset="0%" stop-color="#818CF8"/><stop offset="100%" stop-color="#4338CA"/></radialGradient>
            </defs>
            <circle class="c3-breathe" cx="320" cy="320" r="200" fill="url(#cg-glow)"/>
            <g fill="#fff" aria-hidden="true">${[[60, 90], [580, 70], [540, 580], [90, 560], [610, 330], [30, 320], [200, 40], [450, 610]].map(([x, y], i) => `<circle class="c3-tw" cx="${x}" cy="${y}" r="${1 + (i % 3) * 0.25}" style="animation-delay:${(i * 0.45).toFixed(2)}s"/>`).join('')}</g>
            <g class="c3-spin"><circle cx="320" cy="320" r="232" fill="none" stroke="#2C3170" stroke-width="1.2" stroke-dasharray="2 9"/></g>
            <g class="c3-spinr"><circle cx="320" cy="320" r="270" fill="none" stroke="#1E2256" stroke-width="1" stroke-dasharray="40 14 4 14"/></g>
            <circle r="5" fill="#fff" opacity=".95"><animateMotion dur="11s" repeatCount="indefinite" path="M320 88 A232 232 0 1 1 319.9 88"/></circle>
            <circle r="3.2" fill="#7DD3FC" opacity=".6"><animateMotion dur="11s" begin="-0.25s" repeatCount="indefinite" path="M320 88 A232 232 0 1 1 319.9 88"/></circle>
            <circle cx="320" cy="320" r="150" fill="none" stroke="#1E2256" stroke-width="1"/>
            <g data-nodes></g>
            ${[112, 98, 84, 70].map((r) => `<circle cx="320" cy="320" r="${r}" fill="none" stroke="#1A1E4A" stroke-width="9"/>`).join('')}
            ${[['disk', 112], ['temp', 98], ['mem', 84], ['cpu', 70]].map(([k, r]) => `<circle class="c3-ring" data-ring="${k}" cx="320" cy="320" r="${r}" fill="none" stroke="${COL[k]}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${RING(r).toFixed(1)}" stroke-dashoffset="${RING(r).toFixed(1)}" transform="rotate(-90 320 320)"/>`).join('')}
            <circle cx="320" cy="320" r="52" fill="url(#cg-core)"/>
            <circle class="c3-ping" cx="320" cy="320" r="24" fill="none" stroke="#A5B4FC" stroke-width="1.5"/>
            <text x="320" y="318" text-anchor="middle" fill="#fff" font-size="30" font-weight="800" data-health>–</text>
            <text x="320" y="338" text-anchor="middle" fill="#E0E7FF" font-size="10" font-weight="700" letter-spacing="1.5">GEZOND</text>
          </svg>
          <div class="core3-legend">${[['cpu', 'Processor'], ['mem', 'Geheugen'], ['temp', 'Temperatuur'], ['disk', 'Opslag']].map(([k, l]) => `<span data-leg="${k}"><i style="background:${COL[k]}"></i>${l}<b class="num">–</b></span>`).join('')}</div>
        </section>
        <article class="wg" data-w="alerts" aria-label="Meldingen">
          <div class="wg-h"><h2>${icon('bell', 'sm')}Meldingen <span class="badge hidden" data-badge="notif"></span></h2>
            <button class="btn ghost icon sm" data-allread title="Alles gelezen" aria-label="Alles gelezen">${icon('tick', 'sm')}</button><button class="btn ghost icon sm" data-clear title="Alles wissen" aria-label="Alles wissen">${icon('trash', 'sm')}</button></div>
          <div class="wg-b" data-notifs></div>
        </article>
      </div>
      <div class="d3-widgets" data-grid></div>
    </div>
  </div>`;
  ctx.setFab(null, { hide: !isMobile() });
  $('[data-search]', root).onclick = () => ctx.searchAll();
  $('[data-edit]', root).onclick = () => openPanel();
  $('[data-edit3]', root).onclick = () => (panel ? closePanel() : openPanel());
  $('[data-bell]', root).onclick = () => { setTab('alerts'); };
  $('[data-allread]', root).onclick = () => Notifs.markRead();
  $('[data-clear]', root).onclick = () => Notifs.clearAll();
  unsubs.push(Notifs.mountList($('[data-notifs]', root), { limit: 40, onCount: (n, u) => { $('[data-allread]', root).disabled = !u; $('[data-clear]', root).disabled = !n; for (const b of $$('[data-badge="notif"]', root)) { b.textContent = u; b.classList.toggle('hidden', !u); } } }));
  unsubs.push(Notifs.onChange(() => { attention(); health(); drawTabs(); }));

  // ---------------------------------------------------------------- live server
  function ring(k, pct, color) {
    const c = $(`[data-ring="${k}"]`, root); if (!c) return;
    const r = Number(c.getAttribute('r'));
    c.style.strokeDashoffset = String(RING(r) * (1 - Math.max(0, Math.min(100, pct || 0)) / 100));
    c.setAttribute('stroke', color);
    const l = $(`[data-leg="${k}"] i`, root); if (l) l.style.background = color;
  }
  const leg = (k, v, suffix) => countUp($(`[data-leg="${k}"] b`, root), v == null ? null : Math.round(v), { suffix });
  function applyStats(d) {
    if (!d || !d.now) return; lastStats = d;
    const n = d.now; const memPct = (d.mem.used / d.mem.total) * 100;
    const pick = (v, w, b, base) => (v >= b ? COL.bad : v >= w ? COL.warn : base);
    ring('cpu', n.cpu, pick(n.cpu, 80, 95, COL.cpu)); leg('cpu', n.cpu, '%');
    ring('mem', memPct, pick(memPct, 85, 95, COL.mem)); leg('mem', memPct, '%');
    if (n.temp == null) { ring('temp', 0, COL.temp); leg('temp', null); } else { ring('temp', n.temp / 0.9, pick(n.temp, 70, 80, COL.temp)); leg('temp', n.temp, ' °C'); }
    const ds = d.disks || []; const tot = ds.reduce((a, x) => ({ t: a.t + x.total, u: a.u + x.used }), { t: 0, u: 0 });
    if (tot.t) { const p = (tot.u / tot.t) * 100; ring('disk', p, pick(p, 85, 95, COL.disk)); leg('disk', p, '%'); }
    const dn = $('[data-cdown]', root), up = $('[data-cup]', root);
    if (dn && n.rx != null) dn.textContent = nl(n.rx / 1e6, n.rx < 1e7 ? 2 : 1);
    if (up && n.tx != null) up.textContent = nl(n.tx / 1e6, n.tx < 1e7 ? 2 : 1);
    const hs = $('[data-hostsub]', root);
    if (hs && d.info) hs.textContent = `${d.info.cores ? `${d.info.cores} kernen · ` : ''}${d.info.uptime ? `${fmtUptime(d.info.uptime)} online` : ''}`;
    health(); hero(); renderLive();
  }
  // je websites rond de kern, met pakketjes die naar binnen (lichtblauw) en naar buiten (indigo) stromen
  function renderCore() {
    const g = $('[data-nodes]', root); if (!g || !overview) return;
    const h = $('[data-host]', root); if (h && overview.server && overview.server.name) h.textContent = overview.server.name;
    const list = overview.sites.slice(0, 6); const n = list.length; if (!n) { g.innerHTML = ''; return; }
    const out = [];
    list.forEach((s, i) => {
      const a = (-90 + (360 / n) * i) * Math.PI / 180;
      const x = 320 + Math.cos(a) * 232, y = 320 + Math.sin(a) * 232, ix = 320 + Math.cos(a) * 128, iy = 320 + Math.sin(a) * 128;
      const bad = s.status.state !== 'up'; const col = bad ? COL.bad : '#A5B4FC';
      const pIn = `M${x.toFixed(1)} ${y.toFixed(1)} L${ix.toFixed(1)} ${iy.toFixed(1)}`, pOut = `M${ix.toFixed(1)} ${iy.toFixed(1)} L${x.toFixed(1)} ${y.toFixed(1)}`;
      out.push(`<path d="${pIn}" stroke="#2C3170" stroke-width="1.4"/>`);
      if (!bad) out.push(`<circle r="3.2" fill="#7DD3FC"><animateMotion dur="${(1.8 + (i % 3) * 0.3).toFixed(1)}s" begin="${(i * 0.35).toFixed(2)}s" repeatCount="indefinite" path="${pIn}"/></circle>`);
      if (!bad && i % 2 === 0) out.push(`<circle r="2.6" fill="#A5B4FC"><animateMotion dur="2.9s" begin="${(i * 0.5 + 1).toFixed(2)}s" repeatCount="indefinite" path="${pOut}"/></circle>`);
      out.push(`<a href="#/sites/${encodeURIComponent(s.name)}" class="c3-node" style="transform-origin:${x.toFixed(1)}px ${y.toFixed(1)}px"><title>${esc(s.name)}: ${esc(s.status.text || '')}</title><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="24" fill="#161A44" stroke="${col}" stroke-width="2"/><text x="${x.toFixed(1)}" y="${(y + 5).toFixed(1)}" text-anchor="middle" fill="#fff" font-size="15" font-weight="800">${esc(s.name[0].toUpperCase())}</text><text x="${x.toFixed(1)}" y="${(y + 40).toFixed(1)}" text-anchor="middle" fill="#B9BFEA" font-size="11" font-weight="600">${esc(s.name.length > 14 ? `${s.name.slice(0, 13)}…` : s.name)}</text></a>`);
    });
    g.innerHTML = out.join('');
  }
  try { const s = await api('GET', '/api/stats?range=5m'); hist.rx = (s.history.rx || []).slice(-60); hist.tx = (s.history.tx || []).slice(-60); applyStats(s); } catch { /* */ }
  unsubs.push(Live.on('stats', (d) => {
    const n = d.now || {};
    for (const [k, v] of [['rx', n.rx], ['tx', n.tx]]) { hist[k].push(v == null ? null : v); if (hist[k].length > 60) hist[k].shift(); }
    applyStats(d);
  }));
  const clock = () => {
    const d = new Date(); const day = d.toLocaleDateString('nl-BE', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (x) => x.toUpperCase());
    const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const c = $('[data-clock]', root); if (c) c.textContent = `${day} · ${t}`;
    const m = $('[data-clock-m]', root); if (m) m.textContent = `${day} · ${t}`;
  };
  clock(); timers.push(setInterval(clock, 15000));

  // gezondheid en kop
  function health() {
    let h = 100;
    if (overview) h -= overview.sites.filter((s) => s.status.state === 'down' || s.status.state === 'missing').length * 15;
    if (lastStats && lastStats.now && lastStats.now.temp >= 75) h -= 10;
    const ds = (lastStats && lastStats.disks) || []; if (ds.some((x) => x.used / x.total > 0.9)) h -= 10;
    h -= Math.min(20, Notifs.all().filter((n) => !n.read && (n.level === 'error' || n.level === 'warn')).length * 5);
    h = Math.max(0, Math.round(h));
    const el = $('[data-health]', root); if (el) countUp(el, h);
  }
  function hero() {
    const chips = [];
    if (overview) { const up = overview.sites.filter((s) => s.status.state === 'up').length; chips.push(`${up}/${overview.sites.length} sites online`); }
    if (containerList) chips.push(`${containerList.filter((c) => c.state === 'running').length} containers`);
    if (lastStats && lastStats.info && lastStats.info.uptime) chips.push(`${fmtUptime(lastStats.info.uptime)} online`);
    if (lastStats && lastStats.now && lastStats.now.temp != null) chips.push(`${Math.round(lastStats.now.temp)} °C`);
    const el = $('[data-chips]', root); if (el && chips.length) el.textContent = chips.join(' · ');
  }

  // ---------------------------------------------------------------- vraagt aandacht (meldingen kan je hier ook wegdoen)
  function attention() {
    const el = $('[data-att]', root); if (!el) return;
    const items = [];
    if (overview) for (const s of overview.sites.filter((x) => ['down', 'missing', 'warn'].includes(x.status.state))) items.push({ c: s.status.state !== 'warn', t: `${s.name}: ${s.status.text}`, url: `#/sites/${encodeURIComponent(s.name)}` });
    if (lastStats && lastStats.now && lastStats.now.temp >= 75) items.push({ c: true, t: `Server is warm: ${Math.round(lastStats.now.temp)} °C`, url: '#/server' });
    for (const n of Notifs.all().filter((x) => !x.read && (x.level === 'error' || x.level === 'warn'))) items.push({ c: n.level === 'error', t: n.title, url: (n.url || '#/').replace(/^\//, ''), id: n.id });
    for (const n of Notifs.all().filter((x) => !x.read && x.level !== 'error' && x.level !== 'warn')) items.push({ i: true, t: n.title, url: (n.url || '#/').replace(/^\//, ''), id: n.id });
    el.innerHTML = items.length ? items.slice(0, 2).map((i) => `<a class="it ${i.c ? 'c' : i.i ? 'i' : ''}" href="${esc(i.url)}" ${i.id ? `data-aid="${esc(i.id)}"` : ''}><span class="d"></span><b>${esc(i.t)}</b>${i.id ? `<button class="nx" data-anx aria-label="Wegdoen" title="Wegdoen">${icon('x', 'xs')}</button>` : icon('right', 'xs')}</a>`).join('') + (items.length > 2 ? `<span class="tiny muted" style="padding-left:10px">+ ${items.length - 2} meer bij Meldingen</span>` : '')
      : `<div class="ok">${icon('check')}Alles in orde – niets om je zorgen over te maken.</div>`;
  }
  $('[data-att]', root).addEventListener('click', (e) => {
    const x = e.target.closest('[data-anx]'); if (x) { e.preventDefault(); const a = x.closest('[data-aid]'); removeAnimated(a, () => Notifs.dismiss(a.dataset.aid)); return; }
    const a = e.target.closest('[data-aid]'); if (a) Notifs.markRead([a.dataset.aid]);
  });

  // ---------------------------------------------------------------- widgets
  const W = {
    printer: { link: '#/printer', meta: () => 'openen', body: () => `<div data-printer class="col" style="gap:10px;flex:1">${skel(2)}</div>`, after: loadPrinter },
    internet: { link: '#/netwerk', meta: () => 'details', body: () => `<div data-inet class="col" style="gap:10px;flex:1">${skel(2)}</div>`, after: loadInternet },
    sites: { meta: () => (overview ? `${overview.sites.filter((s) => s.status.state === 'up').length} van ${overview.sites.length}` : ''), link: '#/sites',
      body: () => (overview ? (overview.sites.length ? overview.sites.map((s) => { const bad = s.status.state !== 'up'; return `<a class="wl" href="#/sites/${encodeURIComponent(s.name)}"><span class="fv ${bad ? 'c' : ''}">${esc(s.name[0])}</span><b>${esc(s.name)}</b><small>${esc(s.domain ? s.domain.replace(/.duckdns.org$/, '') : 'thuis')}</small><span class="dt ${bad ? 'c' : ''}" title="${esc(s.status.text)}"></span></a>`; }).join('') : `<div class="empty sm"><b>Nog geen sites</b><a class="btn sm pri" href="#/sites?nieuw=1">Site toevoegen</a></div>`) : skel(3)) },
    containers: { meta: () => (containerList ? `${containerList.filter((c) => c.state === 'running').length} actief` : ''), link: '#/containers',
      body: () => (containerList ? containerList.slice().sort((a, b) => (b.state === 'running') - (a.state === 'running') || a.name.localeCompare(b.name)).map((c) => `<div class="wl"><span class="dt ${c.state === 'running' ? '' : 'n'}"></span><b>${esc(c.name)}</b><small>${c.state === 'running' ? esc(c.stats ? c.stats.mem.split(' / ')[0] : '') : 'gestopt'}</small></div>`).join('') || '<p class="muted small">Geen containers.</p>' : skel(3, { avatar: false })) },
    today: { meta: () => dayLabel(Date.now()), link: '#/agenda', body: () => `<div class="tl" data-tl>${skel(2)}</div>`, after: loadToday },
    tasks: { meta: () => '', link: '#/taken', body: () => `<div data-tasks>${skel(3, { avatar: false })}</div><form class="addrow" data-addtask style="margin-top:auto">${icon('plus', 'sm')}<input placeholder="Taak toevoegen…" enterkeyhint="done" aria-label="Taak toevoegen"></form>`, after: loadTasks },
    actions: { body: () => `<div class="wacts">${ACTIONS.map(([l, ic, url]) => `<a href="${url}">${icon(ic, 'sm')}${esc(l)}</a>`).join('')}</div>` },
    net: { meta: () => 'live', body: () => `<div data-net class="col" style="gap:6px;flex:1;min-height:0"></div><p class="tiny muted row" style="margin:4px 0 0;gap:2px;align-items:center">Huidig verkeer, niet je maximale snelheid${infoTip('Dit is het verkeer dat nu over je netwerkkaart gaat, niet de maximale snelheid van je internet. Die meet je met de snelheidstest bij Internet.')}</p>`, after: renderLive },
    energy: { meta: () => 'nu', link: '#/energie', body: () => `<div data-energy class="col" style="gap:8px;flex:1">${skel(2)}</div>`, after: loadEnergy },
    security: { link: '#/firewall', body: () => `<div data-sec>${skel(2)}</div>`, after: loadSecurity },
    devices: { link: '#/apparaten', body: () => `<div data-dev>${skel(2)}</div>`, after: loadDevices },
    disks: { link: '#/server?tab=schijven', body: () => { const ds = (lastStats && lastStats.disks) || []; return ds.length ? `<div class="col" style="gap:10px">${ds.map((x) => { const p = Math.round((x.used / x.total) * 100); return `<div><div class="row small" style="justify-content:space-between"><b>${esc(x.mount === '/' ? 'Systeem' : x.mount)}</b><span class="num muted">${fmtBytes(x.used, 0)} / ${fmtBytes(x.total, 0)}</span></div><div class="wbar"><span style="width:${p}%;${p > 90 ? 'background:var(--bad)' : p > 85 ? 'background:var(--warn)' : ''}"></span></div></div>`; }).join('')}</div>` : skel(2, { avatar: false }); } },
    countdown: { link: '#/aftellen', body: () => `<div data-cd>${skel(2)}</div>`, after: loadCountdowns },
    note: { meta: () => '', body: () => '<label style="display:flex;flex:1;min-height:0"><span class="sr">Snelle notitie</span><textarea class="notepad" data-note placeholder="Typ hier… (wordt vanzelf bewaard)"></textarea></label>', after: loadNote },
    speed: { link: '#/netwerk', body: () => `<div data-speed>${skel(2)}</div>`, after: loadSpeed },
  };

  function drawTabs() {
    const unread = Notifs.unread();
    const tabs = [['alerts', 'Meldingen', unread], ...chosen.map((k) => [k, LIB.find((l) => l[0] === k)[1], 0])];
    if (!tabs.some((t) => t[0] === tab)) tab = 'alerts';
    $('[data-tabs]', root).innerHTML = tabs.map(([k, l, n]) => `<button role="tab" aria-selected="${k === tab}" class="${k === tab ? 'on' : ''}" data-tab="${k}">${esc(l)}${n ? ` <span class="badge">${n}</span>` : ''}</button>`).join('') + '<button class="add" data-edit2 aria-label="Widgets kiezen">+</button>';
    $('.d3', root).classList.toggle('tab-alerts', tab === 'alerts');
    $$('.d3-widgets .wg', root).forEach((w) => w.classList.toggle('act', w.dataset.w === tab));
  }
  function setTab(t) { tab = t; ls.set('dash-tab', tab); drawTabs(); }
  function drawGrid() {
    const g = $('[data-grid]', root);
    const n = chosen.length + (editing ? 1 : 0);
    const rows = Math.max(1, Math.ceil(n / 2));
    $('[data-main]', root).style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    const place = (i) => `grid-column:${i % 2 === 0 ? 1 : 3};grid-row:${Math.floor(i / 2) + 1}`;
    g.innerHTML = chosen.map((k, i) => { const L = LIB.find((l) => l[0] === k); const w = W[k]; const meta = w.meta ? w.meta() : '';
      return `<article class="wg" data-w="${k}" style="${place(i)}"><div class="wg-h"><h2>${icon(L[3], 'sm')}${esc(L[1])}</h2>${w.link ? `<a class="m" href="${w.link}" data-meta>${esc(meta || 'Openen')}${icon('right', 'xs')}</a>` : `<span class="m" data-meta>${esc(meta)}</span>`}<button class="wg-x" data-x="${k}" aria-label="${esc(L[1])} verbergen">×</button></div><div class="wg-b" data-b>${w.body()}</div></article>`; }).join('')
      + (editing ? `<button class="wg-add" data-add style="${place(chosen.length)}"><span>+</span>Widget toevoegen</button>` : '');
    $('.d3', root).classList.toggle('editing', editing);
    drawTabs();
    for (const k of chosen) if (W[k].after) W[k].after();
  }
  function refresh(k) {
    const el = $(`[data-w="${k}"]`, root); if (!el || !W[k]) return;
    const w = W[k]; const m = $('[data-meta]', el); if (m && w.meta) m.innerHTML = `${esc(w.meta() || (w.link ? 'Openen' : ''))}${w.link ? icon('right', 'xs') : ''}`;
    if (!w.after) $('[data-b]', el).innerHTML = w.body();
  }
  async function saveDash(extra = {}) { try { ctx.app.settings = await api('PUT', '/api/settings', { dashboard: { ...((ctx.app.settings && ctx.app.settings.dashboard) || {}), ...extra } }); } catch (e) { fail(e); } }
  const save = () => saveDash({ widgets: chosen });

  // aanpassen-paneel
  let panel = null;
  function openPanel() {
    if (panel) return;
    editing = true; drawGrid();
    const shade = document.createElement('div'); shade.className = 'wpanel-shade';
    const p = document.createElement('aside'); p.className = 'wpanel'; p.setAttribute('aria-label', 'Widgets kiezen');
    document.body.append(shade, p); panel = { p, shade };
    const draw = () => {
      p.innerHTML = `<div class="wpanel-h"><div class="grow"><h2>Overzicht aanpassen</h2><p>Kies wat je wil zien · ${chosen.length} van ${MAX} plaatsen</p></div><button class="btn icon ghost" data-close aria-label="Sluiten">${icon('x')}</button></div>
        <div class="wpanel-l">${LIB.map(([k, t, d, ic]) => { const on = chosen.includes(k); const full = !on && chosen.length >= MAX; return `<button class="wpick ${on ? 'on' : ''}" data-k="${k}" aria-pressed="${on}" ${full ? 'disabled' : ''}><span class="ic">${icon(ic)}</span><span class="tx"><b>${esc(t)}</b><span>${esc(full ? 'Eerst een andere uitzetten' : d)}</span></span><span class="sw"></span></button>`; }).join('')}</div>
        <div class="wpanel-f"><button class="btn" data-reset>Standaard</button><button class="btn pri grow" data-close>Klaar</button></div>`;
    };
    draw();
    p.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (b) { const k = b.dataset.k; chosen = chosen.includes(k) ? chosen.filter((x) => x !== k) : [...chosen, k]; draw(); drawGrid(); save(); return; }
      if (e.target.closest('[data-reset]')) { chosen = DEFAULT.slice(); draw(); drawGrid(); save(); return; }
      if (e.target.closest('[data-close]')) closePanel();
    });
    shade.onclick = closePanel;
  }
  function closePanel() { if (!panel) return; panel.p.remove(); panel.shade.remove(); panel = null; editing = false; drawGrid(); }

  root.addEventListener('click', (e) => {
    const x = e.target.closest('[data-x]'); if (x) { chosen = chosen.filter((k) => k !== x.dataset.x); drawGrid(); save(); if (panel) { closePanel(); openPanel(); } return; }
    if (e.target.closest('[data-add]') || e.target.closest('[data-edit2]')) { openPanel(); return; }
    const t = e.target.closest('[data-tab]'); if (t) setTab(t.dataset.tab);
  });

  // ---------------------------------------------------------------- gegevens per widget
  async function loadOverview() { try { overview = await api('GET', '/api/overview'); ctx.app.overview = overview; } catch { /* */ } refresh('sites'); health(); hero(); attention(); renderCore(); }
  async function loadContainers() { try { containerList = await api('GET', '/api/containers'); } catch { /* */ } refresh('containers'); hero(); }
  function renderLive() {
    const el = $('[data-net]', root); if (!el) return;
    const rx = hist.rx.filter((v) => v != null), tx = hist.tx.filter((v) => v != null);
    const now = (a) => (a.length ? a[a.length - 1] / 1e6 : 0);
    const max = Math.max(1, ...rx, ...tx);
    const pts = (a) => a.map((v, i) => `${(i / Math.max(1, a.length - 1)) * 600},${135 - (v / max) * 120}`);
    const r = pts(rx);
    el.innerHTML = `<div class="row small" style="gap:14px;font-weight:700;align-items:center"><span class="num"><span style="color:var(--c-down)">↓</span> ${nl(now(rx))} MB/s</span><span class="num"><span style="color:var(--c-up)">↑</span> ${nl(now(tx))} MB/s</span></div>
      <div class="wnet">${r.length > 1 ? `<svg viewBox="0 0 600 140" preserveAspectRatio="none" role="img" aria-label="Netwerkverkeer"><defs><linearGradient id="dnf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--c-down)" stop-opacity=".3"/><stop offset="1" stop-color="var(--c-down)" stop-opacity="0"/></linearGradient></defs><path d="M0,140 L${r.join(' L')} L600,140 Z" fill="url(#dnf)"/><polyline points="${r.join(' ')}" fill="none" stroke="var(--c-down)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><polyline points="${pts(tx).join(' ')}" fill="none" stroke="var(--c-up)" stroke-width="2" stroke-dasharray="4 4" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>` : skel(1, { avatar: false })}</div>`;
  }
  async function loadPrinter() {
    const el = $('[data-printer]', root); if (!el) return;
    let p; try { p = await api('GET', '/api/printer/status'); } catch (x) { el.innerHTML = errorBox('Printer niet bereikbaar', x.message); return; }
    if (!p.configured) { el.innerHTML = `<div class="empty sm"><div class="ei">${icon('printer')}</div><b>Nog geen printer ingesteld</b><div class="small">Vul het IP-adres van je printer in.</div><a class="btn sm pri" href="#/instellingen/printer">Instellen</a></div>`; return; }
    const s = p.state || {}; const t = (p.supplies || []).find((x) => x.kind === 'toner'); const d = (p.supplies || []).find((x) => x.kind === 'drum');
    const lv = (v) => (v == null ? '' : v <= 10 ? 'b' : v <= 20 ? 'w' : '');
    el.innerHTML = `<div class="pr-status"><span class="pic ${esc(s.tone || '')}">${icon(s.icon || 'printer')}</span><span class="grow" style="min-width:0"><b class="ellipsis">${esc(s.label || 'Onbekend')}</b><small class="ellipsis" style="display:block">${esc(s.detail || p.model || '')}</small></span></div>
      ${t ? `<div class="supply"><b>${icon('toner', 'xs')} Toner</b><span class="pc">${t.level == null ? '?' : `${t.level}%`}</span><div class="meter ${lv(t.level)}"><span style="width:${Math.max(2, t.level || 0)}%"></span></div></div>` : ''}
      ${d ? `<div class="supply"><b>${icon('drum', 'xs')} Drum</b><span class="pc">${d.level == null ? '?' : `${d.level}%`}</span><div class="meter ${lv(d.level)}"><span style="width:${Math.max(2, d.level || 0)}%"></span></div></div>` : ''}
      <div class="row" style="margin-top:auto"><span class="small muted grow">${p.jobs && p.jobs.active ? `${p.jobs.active} in de wachtrij` : 'Wachtrij leeg'}</span><a class="btn sm pri" href="#/printer">${icon('printer', 'sm')}Afdrukken</a></div>`;
  }
  async function loadEnergy() {
    const el = $('[data-energy]', root); if (!el) return;
    let e; try { e = await api('GET', '/api/energy?range=week'); } catch (x) { el.innerHTML = errorBox('Energie niet beschikbaar', x.message); return; }
    const cost = (kwh) => `€ ${nl(kwh * e.cfg.price, 2)}`;
    const vals = e.chart.map((x) => x[1] || 0); const mx = Math.max(1, ...vals);
    el.innerHTML = `<div class="row" style="align-items:baseline;gap:8px"><span class="wbig" data-w-now>${e.now == null ? '…' : Math.round(e.now)}</span><span class="muted small">W nu</span></div>
      <div class="row small" style="gap:14px"><span>Vandaag <b>${nl(e.kwh.dag, 2)} kWh</b></span><span>Maand <b>${cost(e.kwh.maand)}</b></span></div>
      <div class="wbars">${vals.map((v, i) => `<span class="${i === vals.length - 1 ? 'c' : ''}" style="height:${Math.max(4, Math.round((v / mx) * 100))}%;animation-delay:${i * 0.04}s"></span>`).join('')}</div>`;
  }
  async function loadSecurity() {
    const el = $('[data-sec]', root); if (!el) return;
    let f = null; try { f = await api('GET', '/api/firewall'); } catch { /* */ }
    const me = ctx.app.me || {};
    const pub = f && f.rules ? f.rules.filter((r) => !r.v6 && r.action === 'ALLOW' && /anywhere|^any$/i.test(r.from)).length : null;
    el.innerHTML = `<div class="wkv"><div class="${f && f.installed && !f.active ? 'c' : ''}"><b>${!f ? '?' : !f.installed ? 'Geen' : f.active ? 'Aan' : 'Uit'}</b><span>firewall</span></div><div><b>${f ? (f.blocked24h || 0).toLocaleString('nl-BE') : '?'}</b><span>tegengehouden (24 u)</span></div><div><b>${pub == null ? '?' : pub}</b><span>open naar internet</span></div><div class="${me.totp ? '' : 'c'}"><b>${me.totp ? '2FA' : 'Geen 2FA'}</b><span>${me.totp ? 'aan' : 'zet aan bij instellingen'}</span></div></div>`;
  }
  async function loadDevices() {
    const el = $('[data-dev]', root); if (!el) return;
    let d; try { d = await api('GET', '/api/devices'); } catch (x) { el.innerHTML = errorBox('Apparaten niet beschikbaar', x.message); return; }
    el.innerHTML = d.wol.length ? d.wol.map((w) => `<div class="wl"><span class="fv ${w.online ? '' : 'c'}">${icon('power', 'xs')}</span><b>${esc(w.name)}</b><small>${w.online ? 'aan' : 'uit'}</small>${w.online ? '' : `<button class="btn sm pri" data-wake="${w.id}">Aanzetten</button>`}</div>`).join('')
      : `<div class="empty sm"><b>Nog geen computers</b><div class="small">${d.devices.length} apparaten op je netwerk.</div><a class="btn sm" href="#/apparaten">Toevoegen</a></div>`;
  }
  async function loadInternet() {
    const el = $('[data-inet]', root); if (!el) return;
    let n; try { n = await api('GET', '/api/network'); } catch (x) { el.innerHTML = errorBox('Netwerk niet beschikbaar', x.message); return; }
    const link = (n.links || [])[0]; const plan = n.plan || { downMbit: 100, upMbit: 10 };
    const sp = n.speed; const err = n.speedError;
    // vergelijken met je abonnement, niet met de kabel (1 Gbit/s kabel is geen 1 Gbit/s internet)
    const pct = sp ? Math.min(1, sp.down / 1e6 / plan.downMbit) : 0;
    const slow = sp && pct < 0.7;
    const mbit = (v) => (v >= 1000 ? `${nl(v / 1000, v % 1000 ? 1 : 0)} Gbit/s` : `${v} Mbit/s`);
    el.innerHTML = `<div class="row" style="gap:14px;align-items:center">
        <div class="ig"><svg viewBox="0 0 120 72" width="112" height="68" role="img" aria-label="Gemeten ${sp ? speedTxt(sp.down) : 'nog niet'}"><path d="M12 64 A48 48 0 0 1 108 64" fill="none" stroke="var(--card-2)" stroke-width="10" stroke-linecap="round"/><path class="ig-v" d="M12 64 A48 48 0 0 1 108 64" fill="none" stroke="${slow ? 'var(--warn)' : 'var(--p)'}" stroke-width="10" stroke-linecap="round" stroke-dasharray="150.8" stroke-dashoffset="${(150.8 * (1 - pct)).toFixed(1)}"/></svg><span><b class="num">${sp ? nl(sp.down / 1e6, 0) : '–'}</b><small>Mbit/s down</small></span></div>
        <div class="col grow small" style="gap:3px">
          <div class="row" style="justify-content:space-between"><span class="muted">Upload</span><b class="num">${sp ? `${nl(sp.up / 1e6, 1)} Mbit/s` : '–'}</b></div>
          <div class="row" style="justify-content:space-between"><span class="muted">Ping</span><b class="num">${sp && sp.ping != null ? `${Math.round(sp.ping)} ms` : '–'}</b></div>
          <div class="row" style="justify-content:space-between"><span class="muted" title="Je abonnement: ${plan.downMbit} Mbit/s down, ${plan.upMbit} Mbit/s up">Van ${plan.downMbit} Mbit/s</span><b class="num">${sp ? `${Math.round((sp.down / 1e6 / plan.downMbit) * 100)}%` : '–'}</b></div>
          <div class="row" style="justify-content:space-between"><span class="muted">${link ? (link.kind === 'wifi' ? 'Wifi' : 'Kabel') : 'Verbinding'}</span><b>${link && link.speed ? mbit(link.speed) : '–'}</b></div>
        </div></div>
      ${err ? `<div class="att3-warn">${icon('alert', 'sm')}<span>Meting mislukt: ${esc(err.error)}</span></div>`
        : link && link.speed && link.speed < 1000 ? `<div class="att3-warn">${icon('alert', 'sm')}Je kabel werkt maar op ${link.speed} Mbit/s. Probeer een andere kabel (Cat5e of beter) of poort.</div>`
        : slow ? `<div class="att3-warn">${icon('alert', 'sm')}Je haalt ${Math.round(pct * 100)}% van je abonnement. <a href="#/netwerk">Waarom?</a></div>` : ''}
      <div class="row" style="gap:8px;margin-top:auto;align-items:center"><span class="muted small grow">${sp ? esc(measuredAt(sp.at)) : 'nog niet gemeten'}</span>
      <button class="btn sm" data-speedrun ${n.speedBusy ? 'disabled' : ''}>${n.speedBusy ? '<span class="spinner"></span>Meten…' : `${icon('refresh', 'sm')}${sp ? 'Opnieuw' : 'Meten'}`}</button></div>`;
  }
  async function loadSpeed() {
    const el = $('[data-speed]', root); if (!el) return;
    let s; try { s = await api('GET', '/api/server/speedtest'); } catch { return; }
    const l = s.last; const err = s.error;
    el.innerHTML = (l ? `<div class="row" style="gap:16px"><span><span class="wbig" style="color:var(--c-down)">${nl(l.down / 1e6, 0)}</span><br><span class="muted small">Mbit/s down · ${mbsTxt(l.down)}</span></span><span><span class="wbig" style="color:var(--c-up)">${nl(l.up / 1e6, 1)}</span><br><span class="muted small">Mbit/s up</span></span>${l.ping != null ? `<span><span class="wbig">${Math.round(l.ping)}</span><br><span class="muted small">ms</span></span>` : ''}</div><p class="muted small" style="margin-top:6px">${esc(measuredAt(l.at))}</p>` : '<p class="muted small">Nog niet gemeten.</p>')
      + (err ? `<p class="speed-err" style="margin-top:6px">${icon('alert', 'sm')}Meting mislukt: ${esc(err.error)}</p>` : '')
      + `<button class="btn sm ${l ? '' : 'pri'}" data-speedrun style="margin-top:8px" ${s.busy ? 'disabled' : ''}>${s.busy ? '<span class="spinner"></span>Meten…' : `${icon('refresh', 'sm')}${l ? 'Opnieuw meten' : 'Nu meten'}`}</button>`;
  }
  async function loadCountdowns() {
    const el = $('[data-cd]', root); if (!el) return;
    let list = []; try { list = await api('GET', '/api/countdowns'); } catch { /* */ }
    const today = sod();
    const items = list.map((c) => ({ ...c, days: Math.round((new Date(`${c.date}T00:00:00`).getTime() - today) / 864e5) })).filter((c) => c.days >= 0).sort((a, b) => a.days - b.days).slice(0, 6);
    el.innerHTML = items.length ? items.map((c, i) => `<a class="wcd ${i === 0 ? '' : 'c'}" href="#/aftellen"><span class="n">${c.days === 0 ? '!' : c.days}<small>${c.days === 0 ? 'vandaag' : c.days === 1 ? 'dag' : 'dagen'}</small></span><span><b style="display:block">${esc(c.title)}</b><span class="muted small">${esc(dayLabel(new Date(`${c.date}T12:00`).getTime()))}</span></span></a>`).join('') : `<div class="empty sm"><b>Niets om af te tellen</b><a class="btn sm" href="#/aftellen">Toevoegen</a></div>`;
  }
  async function loadToday() {
    const el = $('[data-tl]', root); if (!el) return;
    const now = Date.now(), from = sod(), to = addDays(from, 1);
    let list; try { list = await api('GET', `/api/agenda/events?from=${from}&to=${to}`); } catch (e) { el.innerHTML = errorBox('Agenda niet beschikbaar', e.message); return; }
    const timed = list.filter((o) => !o.allDay), allday = list.filter((o) => o.allDay);
    let html = allday.map((o) => `<div class="ad" style="${evColors(o.color)};margin-bottom:4px" data-key="${esc(o.key)}">${esc(o.title)}</div>`).join('');
    let lineDone = false;
    for (const o of timed) {
      if (!lineDone && o.end > now) { html += `<div class="nowline">NU ${hm(now)}</div>`; lineDone = true; }
      const past = o.end < now, cur = o.start <= now && o.end > now;
      html += `<div class="ev ${past ? 'past' : ''} ${cur ? 'now' : ''}" data-key="${esc(o.key)}" style="${evColors(o.color)}"><div class="t">${hm(o.start)}<small>${hm(o.end)}</small></div><div class="bar"></div><div class="ellipsis"><b class="ellipsis">${esc(o.title)}</b><span class="d ellipsis">${o.location ? `${icon('pin')}${esc(o.location)}` : ''}${!past && o.start > now && o.start - now < 3 * 3600e3 ? ` ${until(o.start)}` : cur ? ' nu bezig' : ''}</span></div></div>`;
    }
    if (!list.length) html = `<div class="empty sm"><div class="ei">${icon('cal')}</div><b>Niets gepland vandaag</b><div class="small">Geniet ervan!</div></div>`;
    el.innerHTML = html;
    el.onclick = (e) => { const r = e.target.closest('[data-key]'); if (!r) return; const o = list.find((x) => x.key === r.dataset.key); if (o) openEvent(o, { onChange: loadToday }); };
  }
  async function loadTasks() {
    const el = $('[data-tasks]', root); if (!el) return;
    try { taskData = await api('GET', '/api/tasks'); } catch (e) { el.innerHTML = errorBox('Taken niet beschikbaar', e.message); return; }
    const open = taskData.tasks.filter((t) => !t.done && !t.parent).sort((a, b) => (a.dueMs || 9e15) - (b.dueMs || 9e15));
    const w = $('[data-w="tasks"] [data-meta]', root); if (w) w.innerHTML = `${open.length ? `${open.length} open` : 'Openen'}${icon('right', 'xs')}`;
    el.innerHTML = open.length ? open.slice(0, 12).map((t) => { const late = t.dueMs && t.dueMs < sod(); return `<div class="task" data-uid="${esc(t.uid)}"><button class="cb round" data-done aria-label="Afvinken">${icon('tick')}</button><div class="tt" data-open><b>${esc(t.title)}</b><small>${t.dueMs ? `<span class="${late ? 'late' : ''}">${esc(dayLabel(t.dueMs))}</span>` : ''}</small></div></div>`; }).join('')
      : `<div class="empty sm"><div class="ei">${icon('check')}</div><b>Alles gedaan</b><div class="small">Geen openstaande taken.</div></div>`;
  }
  async function loadNote() {
    const ta = $('[data-note]', root); if (!ta) return;
    try { quickNote = await api('GET', '/api/notes/quick'); } catch { return; }
    if (document.activeElement !== ta) ta.value = quickNote.body || '';
  }
  const saveNote = debounce(async () => { const ta = $('[data-note]', root); if (!ta || !quickNote) return; try { await api('PUT', `/api/notes/${quickNote.id}`, { body: ta.value, clientId: 'dash' }); } catch (e) { fail(e); } }, 700);

  root.addEventListener('input', (e) => { if (e.target.closest('[data-note]')) saveNote(); });
  root.addEventListener('submit', async (e) => {
    if (!e.target.closest('[data-addtask]')) return;
    e.preventDefault(); const inp = $('input', e.target); const v = inp.value.trim(); if (!v) return; inp.value = '';
    try { const p = await api('POST', '/api/quick/parse', { text: v }); await api('POST', '/api/tasks', { title: p.title || v, due: p.kind === 'event' ? p.start : p.due || null, repeat: p.repeat || null }); loadTasks(); } catch (x) { fail(x); }
  });
  root.addEventListener('click', async (e) => {
    const row = e.target.closest('.task[data-uid]');
    if (row && taskData) {
      const t = taskData.tasks.find((x) => x.uid === row.dataset.uid); if (!t) return;
      if (e.target.closest('[data-done]')) { e.target.closest('[data-done]').classList.add('on'); row.classList.add('done'); try { await api('PUT', `/api/tasks/${t.list}/${encodeURIComponent(t.href)}`, { uid: t.uid, done: true }); } catch (x) { fail(x); } setTimeout(() => removeAnimated(row, loadTasks), 350); return; }
      if (e.target.closest('[data-open]')) { editTask(t, taskData.lists, loadTasks); return; }
    }
    const wk = e.target.closest('[data-wake]');
    if (wk) { wk.disabled = true; try { await api('POST', `/api/devices/wol/${wk.dataset.wake}/wake`); toast('Signaal verstuurd – de computer start zo'); setTimeout(loadDevices, 15000); } catch (x) { fail(x); wk.disabled = false; } return; }
    const sp = e.target.closest('[data-speedrun]');
    if (sp) { sp.disabled = true; sp.innerHTML = '<span class="spinner"></span>Meten…'; try { await api('POST', '/api/server/speedtest'); } catch (x) { fail(x); } loadSpeed(); loadInternet(); }
  });

  // meldingen aanzetten (eenmalige uitnodiging)
  (async () => {
    const el = $('[data-promo]', root); if (ls.get('promoPushDone')) return;
    let s; try { s = await pushState(); } catch { return; }
    if (s.enabled || s.iosNeedsInstall || !s.supported) return;
    el.innerHTML = `<div class="promo rise"><div class="ib">${icon('bell')}</div><div class="grow"><b>Pushmeldingen op dit toestel</b><small>Herinneringen, printer en waarschuwingen over je server.</small></div><button class="btn pri sm keep" data-on>Aanzetten</button><button class="btn ghost icon sm keep" data-px aria-label="Niet nu">${icon('x', 'sm')}</button></div>`;
    $('[data-px]', el).onclick = () => { ls.set('promoPushDone', true); removeAnimated(el.firstElementChild); };
    $('[data-on]', el).onclick = async () => { try { await enablePush(); toast('Meldingen staan aan', { icon: 'bell' }); ls.set('promoPushDone', true); el.innerHTML = ''; } catch (x) { fail(x); } };
  })();

  drawGrid();
  loadOverview(); loadContainers();
  unsubs.push(Live.on('sites', debounce(loadOverview, 600)));
  unsubs.push(Live.on('containers', (map) => { if (!containerList) return; for (const c of containerList) if (map[c.name]) c.stats = map[c.name]; refresh('containers'); }));
  unsubs.push(Live.on('agenda', debounce(() => { loadToday(); loadTasks(); }, 500)));
  unsubs.push(Live.on('countdowns', loadCountdowns));
  unsubs.push(Live.on('printer', debounce(() => { if (chosen.includes('printer')) loadPrinter(); }, 300)));
  unsubs.push(Live.on('speedtest', debounce(() => { if (chosen.includes('internet')) loadInternet(); loadSpeed(); }, 300)));
  unsubs.push(Live.on('notes', (d) => { if (!d || d.from !== 'dash') loadNote(); }));
  unsubs.push(bus.on('changed', () => { loadToday(); loadTasks(); loadCountdowns(); }));
  timers.push(setInterval(() => { if (document.hidden) return; refresh('disks'); }, 30000));
  timers.push(setInterval(() => { if (document.hidden) return; loadToday(); if (chosen.includes('energy')) loadEnergy(); if (chosen.includes('internet')) loadInternet(); if (chosen.includes('printer')) loadPrinter(); }, 60000));
  timers.push(setInterval(() => { if (!document.hidden) loadContainers(); }, 45000));
  return () => { closePanel(); unsubs.forEach((u) => u()); timers.forEach(clearInterval); };
}
