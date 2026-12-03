/* Server: live overzicht (widgets en grafieken die je zelf kiest), netwerk, schijven (elk deel apart), processen, onderhoud en terminal. */
import { $, $$, esc, icon, api, toast, fail, confirmSheet, fmtBytes, fmtUptime, ago, debounce, isMobile, emptyState, skel, errorBox, countUp, T, hm } from '../core.js';
import * as Live from '../live.js';
import { line, spark } from '../charts.js';
import { termPanel } from './terminal.js';
import { networkPanel } from './network.js';

const TABS = [['overzicht', 'Overzicht', 'activity'], ['netwerk', 'Netwerk', 'wifi'], ['schijven', 'Schijven', 'disk'], ['processen', 'Processen', 'list'], ['onderhoud', 'Onderhoud', 'wrench'], ['terminal', 'Terminal', 'terminal']];
const RANGES = [['5m', '5 min'], ['1h', '1 uur'], ['24h', '24 uur'], ['7d', '7 dagen']];
const nl = (n, d = 0) => Number(n || 0).toLocaleString('nl-BE', { minimumFractionDigits: d, maximumFractionDigits: d });
const MBs = (v) => (v == null ? '–' : `${nl(v / 1e6, v < 1e6 ? 2 : v < 1e7 ? 1 : 0)} MB/s`);
const pct = (v) => (v == null ? '–' : `${Math.round(v)}%`);
const deg = (v) => (v == null ? '–' : `${Math.round(v)} °C`);
const lvl = (v, w, b) => (v == null ? '' : v >= b ? 'b' : v >= w ? 'w' : '');
const TH = { cpu: { warn: 80, bad: 95 }, mem: { warn: 85, bad: 95 }, temp: { warn: 70, bad: 80 }, disk: { warn: 85, bad: 95 } };
const useCls = (p) => lvl(p, 85, 95);
const meter = (p, cls = '') => `<div class="meter ${cls}"><span style="width:${Math.max(1.5, Math.min(100, p || 0))}%"></span></div>`;
const sums = (d) => (d.disks || []).reduce((a, x) => ({ total: a.total + x.total, used: a.used + x.used, free: a.free + x.free }), { total: 0, used: 0, free: 0 });
const statsLine = (vals, fmt) => { const v = (vals || []).filter((x) => x != null); if (!v.length) return ''; const avg = v.reduce((a, b) => a + b, 0) / v.length; return `<span>gem. <b>${esc(fmt(avg))}</b></span><span>hoogste <b>${esc(fmt(Math.max(...v)))}</b></span><span>laagste <b>${esc(fmt(Math.min(...v)))}</b></span>`; };

// ---------------------------------------------------------------- widgets
const kpi = (id, title, ic, def) => ({ id, title, icon: ic, sizes: [1, 2, 4], size: 1, kind: 'kpi', ...def });
const chart = (id, title, ic, def) => ({ id, title, icon: ic, sizes: [2, 4], size: 2, kind: 'chart', ...def });
const W = [
  kpi('cpu', 'Processor', 'cpu', { val: (d) => d.now.cpu, fmt: '%', warn: (d) => lvl(d.now.cpu, 80, 95), sub: (d) => `belasting ${(d.info.load || []).map((l) => l.toFixed(2).replace('.', ',')).join(' · ')}`, spark: ['cpu', 'var(--c-cpu)', 100] }),
  kpi('temp', 'Temperatuur', 'temp', { val: (d) => d.now.temp, fmt: ' °C', warn: (d) => lvl(d.now.temp, 70, 80), sub: (d) => (d.now.temp == null ? 'geen sensor gevonden' : d.now.temp >= 80 ? 'te heet!' : d.now.temp >= 70 ? 'warm' : 'normaal'), spark: ['temp', 'var(--c-temp)'] }),
  kpi('mem', 'Geheugen', 'mem', { val: (d) => (d.mem.used / d.mem.total) * 100, fmt: '%', warn: (d) => lvl((d.mem.used / d.mem.total) * 100, 85, 95), sub: (d) => `${fmtBytes(d.mem.used)} van ${fmtBytes(d.mem.total)}`, spark: ['mem', 'var(--c-mem)', 100] }),
  kpi('disk', 'Opslag', 'disk', { val: (d) => { const s = sums(d); return s.total ? (s.used / s.total) * 100 : null; }, fmt: '% vol', warn: (d) => { const s = sums(d); return lvl(s.total ? (s.used / s.total) * 100 : 0, 85, 95); }, sub: (d) => { const s = sums(d); return `${fmtBytes(s.free)} vrij van ${fmtBytes(s.total)}`; }, bar: (d) => { const s = sums(d); return s.total ? (s.used / s.total) * 100 : 0; } }),
  kpi('net', 'Netwerk nu', 'wifi', { text: (d) => `↓ ${MBs(d.now.rx)}`, sub: (d) => `↑ ${MBs(d.now.tx)}`, spark: ['rx', 'var(--c-down)'] }),
  kpi('uptime', 'Online sinds', 'clock', { text: (d) => fmtUptime(d.info.uptime), sub: () => 'zonder herstart' }),
  kpi('swap', 'Swap', 'mem', { val: (d) => (d.mem.swapTotal ? (d.mem.swapUsed / d.mem.swapTotal) * 100 : 0), fmt: '%', sub: (d) => `${fmtBytes(d.mem.swapUsed)} van ${fmtBytes(d.mem.swapTotal)}`, bar: (d) => (d.mem.swapTotal ? (d.mem.swapUsed / d.mem.swapTotal) * 100 : 0) }),
  chart('chart-cpu', 'Processorgebruik', 'cpu', { size: 4, unit: '%', series: (h) => [{ name: 'Processor', values: h.cpu, color: 'var(--c-cpu)' }], fmt: pct, yMax: 100, th: TH.cpu, nowCls: (v) => lvl(v, 80, 95) }),
  chart('chart-temp', 'Temperatuur', 'temp', { unit: '°C', series: (h) => [{ name: 'Temperatuur', values: h.temp, color: 'var(--c-temp)' }], fmt: deg, minMax: 60, th: TH.temp, nowCls: (v) => lvl(v, 70, 80), empty: 'Geen temperatuursensor gevonden. Op je server: sudo apt install lm-sensors' }),
  chart('chart-mem', 'Geheugengebruik', 'mem', { unit: '%', series: (h) => [{ name: 'Geheugen', values: h.mem, color: 'var(--c-mem)' }], fmt: pct, yMax: 100, th: TH.mem, nowCls: (v) => lvl(v, 85, 95) }),
  chart('chart-net', 'Netwerkverkeer', 'wifi', { unit: 'MB/s', series: (h) => [{ name: 'Download', values: h.rx, color: 'var(--c-down)' }, { name: 'Upload', values: h.tx, color: 'var(--c-up)' }], fmt: MBs, tickFmt: (v) => nl(v / 1e6, v === 0 ? 0 : v < 1e6 ? 2 : v < 1e7 ? 1 : 0), tip: 'Het verkeer dat op dat moment over je netwerkkaart ging, niet de maximale snelheid van je internet. Die meet je met de snelheidstest (tabblad Netwerk).' }),
  chart('chart-io', 'Schijfactiviteit', 'disk', { unit: 'MB/s', series: (h) => [{ name: 'Lezen', values: h.rd, color: 'var(--c-mem)' }, { name: 'Schrijven', values: h.wr, color: 'var(--c-disk)' }], fmt: MBs, tickFmt: (v) => nl(v / 1e6, v === 0 ? 0 : v < 1e6 ? 2 : v < 1e7 ? 1 : 0) }),
  { id: 'cores', title: 'Processorkernen', icon: 'cpu', sizes: [2, 4], size: 2, body: (d) => `<div class="card-head"><h3>${icon('cpu')}Processorkernen</h3></div>${(d.now.cores || []).length ? `<div class="cores" style="margin-top:0">${d.now.cores.map((c, i) => `<div class="core"><span class="muted">Kern ${i + 1}</span>${meter(c, lvl(c, 80, 95))}<b>${c}%</b></div>`).join('')}</div>` : '<p class="muted small">Aan het meten…</p>'}` },
  { id: 'temps', title: 'Temperaturen', icon: 'temp', sizes: [2, 4], size: 2, body: (d) => `<div class="card-head"><h3>${icon('temp')}Temperaturen</h3></div>${(d.temps || []).length ? `<ul class="rows">${d.temps.map((t) => `<li><span>${esc(t.label)} <small class="faint">${esc(t.chip)}</small></span><b>${t.value >= 80 ? '<span class="tag b">heet</span> ' : t.value >= 70 ? '<span class="tag w">warm</span> ' : ''}${deg(t.value)}</b></li>`).join('')}</ul>` : '<p class="muted small">Geen sensoren gevonden. Op je server: <code>sudo apt install lm-sensors</code></p>'}` },
  { id: 'disks', title: 'Opslag per deel', icon: 'disk', sizes: [2, 4], size: 2, body: (d) => `<div class="card-head"><h3>${icon('disk')}Opslag per deel</h3><a class="btn sm ghost" href="#/server?tab=schijven">Indeling ${icon('right', 'xs')}</a></div>${(d.disks || []).map((x) => { const p = (x.used / x.total) * 100; return `<div class="part"><span class="sw" style="--c:${p >= 95 ? 'var(--bad)' : p >= 85 ? 'var(--warn)' : 'var(--c-disk)'}"></span><b>${x.mount === '/' ? 'Systeem (/)' : esc(x.mount)}</b><span class="v">${fmtBytes(x.free)} vrij</span><small>${esc(x.device)} · ${esc(x.type)} · ${fmtBytes(x.used)} van ${fmtBytes(x.total)} (${Math.round(p)}%)</small>${meter(p, useCls(p) || 's')}</div>`; }).join('') || '<p class="muted small">Geen schijven gevonden.</p>'}` },
  { id: 'top', title: 'Drukste containers', icon: 'box', sizes: [2, 4], size: 2, body: () => `<div class="card-head"><h3>${icon('box')}Drukste containers</h3><a class="btn sm ghost" href="#/containers">Alle ${icon('right', 'xs')}</a></div><div data-top>${skel(3, { avatar: false })}</div>` },
  { id: 'info', title: 'Over deze server', icon: 'info', sizes: [2, 4], size: 2, body: (d) => `<div class="card-head"><h3>${icon('info')}Over deze server</h3></div><ul class="rows">
      <li><span>Systeem</span><b>${esc(d.info.os)}</b></li><li><span>Kernel</span><b>${esc(d.info.kernel)}</b></li><li><span>Processor</span><b>${esc(d.info.cpuModel)}</b></li><li><span>Kernen</span><b>${d.info.cores}</b></li>
      <li><span>Lokaal IP</span><b>${esc(d.lanIp || '–')}</b></li><li><span>Publiek IP</span><b>${esc(d.publicIp || '–')}</b></li><li><span>Netwerkkaarten</span><b>${esc(((d.net && d.net.ifaces) || []).join(', ') || '–')}</b></li></ul>` },
];
const BY = Object.fromEntries(W.map((w) => [w.id, w]));
const DEFAULT = ['cpu', 'temp', 'mem', 'disk', 'chart-cpu', 'chart-temp', 'chart-mem', 'chart-net', 'chart-io', 'cores', 'disks', 'top', 'temps', 'info'];
const defaultLayout = () => W.map((w) => ({ id: w.id, size: w.size, hidden: !DEFAULT.includes(w.id) })).sort((a, b) => (DEFAULT.indexOf(a.id) + 99 * a.hidden) - (DEFAULT.indexOf(b.id) + 99 * b.hidden));
function normalize(l) {
  const out = (l || []).filter((x) => BY[x.id]).map((x) => ({ id: x.id, size: BY[x.id].sizes.includes(x.size) ? x.size : BY[x.id].size, hidden: !!x.hidden }));
  for (const w of W) if (!out.some((x) => x.id === w.id)) out.push({ id: w.id, size: w.size, hidden: true });
  return out;
}

export default async function server(root, ctx) {
  let tab = TABS.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : 'overzicht';
  let cleanupTab = null;
  ctx.layout('all', 'srv');
  root.innerHTML = `<div class="srv-page fill">
    <div class="top"><a class="iconbtn back" href="#/meer" aria-label="Terug">${icon('left')}</a><div class="ib hero">${icon('server')}</div><div class="grow ellipsis"><h1 data-name>Server</h1><p data-sub class="ellipsis">&nbsp;</p></div>
      <div class="actions"><span class="pill ok" data-up hidden></span></div></div>
    <div class="tabs" role="tablist">${TABS.map(([k, l, ic]) => `<button role="tab" data-t="${k}" class="${k === tab ? 'on' : ''}">${icon(ic, 'sm')}${l}</button>`).join('')}</div>
    <div class="srv-body" data-body></div></div>`;
  ctx.setFab(null, { hide: true });
  (async () => { try { const s = await api('GET', '/api/server/summary'); $('[data-name]', root).textContent = s.hostname || 'Server'; const u = $('[data-up]', root); u.hidden = false; u.textContent = `online ${fmtUptime(s.uptime)}`; } catch { /* */ } })();

  function setTab(t) {
    if (cleanupTab) { try { cleanupTab(); } catch { /* */ } cleanupTab = null; }
    tab = t; $$('[data-t]', root).forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    history.replaceState(null, '', `#/server${t === 'overzicht' ? '' : `?tab=${t}`}`);
    const body = $('[data-body]', root); body.innerHTML = ''; body.classList.toggle('fitbody', t === 'terminal'); body.scrollTop = 0;
    root.classList.toggle('term', t === 'terminal');
    cleanupTab = ({ overzicht: overviewTab, netwerk: (b) => networkPanel(b), schijven: disksTab, processen: procTab, onderhoud: maintTab, terminal: termTab })[t](body, root) || null;
    body.classList.add('rise'); setTimeout(() => body.classList.remove('rise'), 320);
  }
  root.addEventListener('click', (e) => { const t = e.target.closest('[data-t]'); if (t) setTab(t.dataset.t); });
  setTab(tab);
  return { cleanup: () => { if (cleanupTab) cleanupTab(); }, update: (r) => { const t = r.query.tab || 'overzicht'; if (t !== tab) setTab(t); return true; } };
}

// ======================================================================= overzicht (widgets)
function overviewTab(body, root) {
  let range = '1h', last = null, editing = false, layout = null, dragId = null, saveT = null, raf = 0, topList = [], liveStats = {}, timer2 = null, alive = true;
  body.innerHTML = `<div class="toolbar"><div class="seg" data-range role="group" aria-label="Periode">${RANGES.map(([k, l]) => `<button data-r="${k}" class="${k === range ? 'on' : ''}">${l}</button>`).join('')}</div><span class="small faint" data-span></span><span class="grow"></span><button class="btn sm" data-edit>${icon('layout', 'sm')}<span>Aanpassen</span></button></div>
    <div class="srv-grid" data-grid>${Array.from({ length: 4 }, () => '<div class="card"><span class="skel" style="display:block;height:84px"></span></div>').join('')}</div><div data-add style="margin-top:12px"></div>`;
  const grid = $('[data-grid]', body);
  const save = () => { clearTimeout(saveT); saveT = setTimeout(() => api('PUT', '/api/layout', layout).catch(fail), 300); };
  function build() {
    grid.innerHTML = layout.filter((l) => !l.hidden).map((l) => {
      const w = BY[l.id];
      const tools = editing ? `<div class="w-tools"><span class="grip">${icon('grip', 'sm')}</span><button data-act="left" aria-label="Naar voren">${icon('left', 'xs')}</button><button data-act="right" aria-label="Naar achteren">${icon('right', 'xs')}</button>${w.sizes.map((s) => `<button data-act="size" data-size="${s}" class="${s === l.size ? 'on' : ''}">${{ 1: 'Klein', 2: 'Half', 4: 'Breed' }[s]}</button>`).join('')}<button data-act="hide" aria-label="Verbergen" style="margin-left:auto">${icon('eyeoff', 'xs')}</button></div>` : '';
      if (w.kind === 'kpi') return `<section class="card widget stat w-${l.size} ${editing ? 'editing' : ''}" data-wid="${l.id}" ${editing ? 'draggable="true"' : ''}>${tools}<div class="lab">${icon(w.icon)}${esc(w.title)}</div><div class="big num" data-v>–</div><div class="sb" data-s>&nbsp;</div>${w.spark ? '<div class="spark" data-spark></div>' : w.bar ? '<div style="margin-top:8px" data-bar></div>' : ''}</section>`;
      if (w.kind === 'chart') {
        const ser = w.series({});
        return `<section class="card widget chart-card w-${l.size} ${editing ? 'editing' : ''}" data-wid="${l.id}" ${editing ? 'draggable="true"' : ''}>${tools}<div class="chart-top"><div class="ct-l"><h3>${icon(w.icon, 'sm')}${esc(w.title)} <span class="unit">${esc(w.unit)}</span>${w.tip ? ` <span class="ntip" tabindex="0" data-tip="${esc(w.tip)}">i</span>` : ''}</h3><div class="chart-now" data-now>–</div></div>${ser.length > 1 ? `<div class="legend">${ser.map((s) => `<span><i class="lk" style="--c:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : ''}</div><div data-box></div><div class="chart-stats" data-stats></div></section>`;
      }
      return `<section class="card widget w-${l.size} ${editing ? 'editing' : ''}" data-wid="${l.id}" ${editing ? 'draggable="true"' : ''}>${tools}<div class="w-body"></div></section>`;
    }).join('');
    const hidden = layout.filter((l) => l.hidden);
    $('[data-add]', body).innerHTML = editing ? `<div class="card rise"><div class="row" style="flex-wrap:wrap"><div class="grow"><h3>Widgets toevoegen</h3><p class="sub">${hidden.length ? 'Tik op een widget om hem toe te voegen. Sleep widgets om ze te verplaatsen.' : 'Alle widgets staan al op de pagina.'}</p></div><button class="btn sm" data-act="reset">${icon('undo', 'sm')}Standaard</button><button class="btn sm pri" data-act="done">${icon('tick', 'sm')}Klaar</button></div>
      ${hidden.length ? `<div class="chips" style="margin-top:12px">${hidden.map((l) => `<button class="chip" data-act="show" data-id="${l.id}">${icon(BY[l.id].icon, 'xs')}${esc(BY[l.id].title)} ${icon('plus', 'xs')}</button>`).join('')}</div>` : ''}</div>` : '';
    if (last) fill(last);
  }
  function fill(d) {
    const h = d.history || { t: [] };
    $('[data-sub]', root).textContent = `${d.info.os} · ${d.info.cpuModel} · ${d.info.cores} kernen`;
    const dm = (t) => { const x = new Date(t); return `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')} ${hm(t)}`; };
    const sp = $('[data-span]', body); if (sp && h.t.length > 1) sp.textContent = range === '24h' || range === '7d' ? `${dm(h.t[0])} – ${dm(h.t[h.t.length - 1])}` : `${hm(h.t[0])} – ${hm(h.t[h.t.length - 1])}`;
    for (const el of $$('[data-wid]', grid)) {
      const w = BY[el.dataset.wid];
      if (w.kind === 'chart') {
        const series = w.series(h).map((s) => ({ ...s, values: s.values || [] }));
        const box = $('[data-box]', el); const now = $('[data-now]', el);
        const nowV = series.map((s) => { const v = s.values.filter((x) => x != null); return v.length ? v[v.length - 1] : null; });
        // huidige waarde groot bovenaan (live, niet het gemiddelde van de laatste groep)
        const liveNow = (k) => ({ 'chart-cpu': d.now.cpu, 'chart-temp': d.now.temp, 'chart-mem': d.mem ? (d.mem.used / d.mem.total) * 100 : null })[k];
        if (series.length === 1) { const v = liveNow(w.id) ?? nowV[0]; now.textContent = v == null ? '–' : w.fmt(v); now.className = `chart-now ${w.nowCls ? w.nowCls(v) : ''}`; }
        else { const cur = w.id === 'chart-net' ? [d.now.rx, d.now.tx] : [d.now.rd, d.now.wr]; now.innerHTML = series.map((s, i) => `<span style="color:${s.color}">${i ? '↑' : '↓'}</span> ${esc(w.fmt(cur[i] ?? nowV[i]))}`).join(' <span class="sep">·</span> '); }
        if (w.empty && series.every((s) => !s.values.some((v) => v != null))) { box.innerHTML = `<div class="chart-empty">${esc(w.empty)}</div>`; $('[data-stats]', el).innerHTML = ''; continue; }
        line(box, { t: h.t, series, fmt: (v, tick) => (tick && w.tickFmt ? w.tickFmt(v) : w.fmt(v)), yMax: w.yMax, minMax: w.minMax, thresholds: w.th, label: `${w.title} in ${w.unit}`, seconds: range === '5m' || range === '1h', keepHoverT: box._hoverT, height: isMobile() ? 160 : el.classList.contains('w-4') ? 200 : 180 });
        $('[data-stats]', el).innerHTML = series.map((s) => `<div class="row" style="gap:12px">${series.length > 1 ? `<i class="lk" style="--c:${s.color}"></i>` : ''}${statsLine(s.values, w.fmt)}</div>`).join('');
      } else if (w.kind === 'kpi') {
        const v = $('[data-v]', el); const s = $('[data-s]', el);
        if (w.val) { const x = w.val(d); countUp(v, x == null ? null : Math.round(x), { suffix: w.fmt }); v.className = `big num ${w.warn ? w.warn(d) : ''}`.trim(); }
        else v.textContent = w.text(d);
        s.textContent = w.sub ? w.sub(d) : '';
        if (w.spark) { const [k, c, mx] = w.spark; const box = $('[data-spark]', el); if (box) spark(box, (h[k] || []).slice(-90), c, mx, 30); }
        if (w.bar) { const b = $('[data-bar]', el); const p = w.bar(d); b.innerHTML = meter(p, useCls(p) || ''); }
      } else {
        const b = $('.w-body', el); b.innerHTML = w.body(d);
        if (w.id === 'top') drawTop();
      }
    }
  }
  function drawTop() {
    const el = $('[data-top]', grid); if (!el) return;
    const top = topList.filter((c) => c.state === 'running').map((c) => ({ ...c, stats: liveStats[c.name] || c.stats })).sort((a, b) => (b.stats?.cpu || 0) - (a.stats?.cpu || 0)).slice(0, 6);
    el.innerHTML = top.length ? `<ul class="rows">${top.map((c) => `<li><span class="ellipsis"><b style="color:var(--text)">${esc(c.name)}</b></span><b>${c.stats ? `${c.stats.cpu.toFixed(1).replace('.', ',')}%` : '–'} <small class="faint">${esc(c.stats?.mem?.split(' / ')[0] || '')}</small></b></li>`).join('')}</ul>` : '<p class="muted small">Geen draaiende containers.</p>';
  }
  const SPAN = { '5m': 5 * 60e3, '1h': 3600e3 };
  const FIELDS = ['cpu', 'temp', 'mem', 'rx', 'tx', 'rd', 'wr'];
  function merge(p, add = true) {
    if (!last || !p.now) return;
    last.now = p.now; last.mem = p.mem; last.temps = p.temps; last.disks = p.disks; Object.assign(last.info, p.info);
    const h = last.history;
    if (add && h && SPAN[range] && (!h.t.length || p.now.t > h.t[h.t.length - 1])) {
      h.t.push(p.now.t); for (const f of FIELDS) { const v = f === 'mem' ? (p.mem.used / p.mem.total) * 100 : p.now[f]; h[f].push(v == null ? null : Math.round(v * 10) / 10); }
      const from = p.now.t - SPAN[range]; let cut = 0; while (cut < h.t.length && h.t[cut] < from) cut++;
      if (cut) { h.t.splice(0, cut); for (const f of FIELDS) h[f].splice(0, cut); }
    }
  }
  const draw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (alive && last && !document.hidden && !dragId) fill(last); }); };
  async function load() { try { last = await api('GET', `/api/stats?range=${range}`); if (Live.last.stats) merge(Live.last.stats, false); draw(); } catch (e) { grid.innerHTML = `<div class="w-4">${errorBox('Metingen niet geladen', e.message)}</div>`; } }
  async function loadTop() { try { topList = await api('GET', '/api/containers'); drawTop(); } catch { /* */ } }
  const move = (id, dir) => { const vis = layout.filter((l) => !l.hidden); const i = vis.findIndex((l) => l.id === id); const j = i + dir; if (j < 0 || j >= vis.length) return; const a = layout.indexOf(vis[i]), b = layout.indexOf(vis[j]); [layout[a], layout[b]] = [layout[b], layout[a]]; save(); build(); };
  body.addEventListener('click', (e) => {
    const r = e.target.closest('[data-r]'); if (r) { range = r.dataset.r; $$('[data-r]', body).forEach((x) => x.classList.toggle('on', x === r)); clearInterval(timer2); if (!SPAN[range]) timer2 = setInterval(() => { if (!document.hidden) load(); }, 60000); load(); return; }
    if (e.target.closest('[data-edit]')) { editing = !editing; $('[data-edit] span', body).textContent = editing ? 'Klaar' : 'Aanpassen'; build(); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.closest('[data-wid]')?.dataset.wid || b.dataset.id; const l = layout.find((x) => x.id === id);
    switch (b.dataset.act) {
      case 'left': move(id, -1); break; case 'right': move(id, 1); break;
      case 'size': l.size = Number(b.dataset.size); save(); build(); break;
      case 'hide': l.hidden = true; save(); build(); break;
      case 'show': l.hidden = false; layout.splice(layout.indexOf(l), 1); layout.splice(layout.filter((x) => !x.hidden).length, 0, l); save(); build(); break;
      case 'reset': layout = defaultLayout(); api('DELETE', '/api/layout').catch(() => {}); build(); toast('Standaard-indeling hersteld'); break;
      case 'done': $('[data-edit]', body).click(); break;
      default:
    }
  });
  grid.addEventListener('dragstart', (e) => { const el = e.target.closest('[data-wid]'); if (!el || !editing) return; dragId = el.dataset.wid; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
  grid.addEventListener('dragend', () => { $$('.drop-before', grid).forEach((x) => x.classList.remove('drop-before')); dragId = null; });
  grid.addEventListener('dragover', (e) => { if (!dragId) return; const el = e.target.closest('[data-wid]'); if (!el) return; e.preventDefault(); $$('.drop-before', grid).forEach((x) => x.classList.remove('drop-before')); if (el.dataset.wid !== dragId) el.classList.add('drop-before'); });
  grid.addEventListener('drop', (e) => { if (!dragId) return; const el = e.target.closest('[data-wid]'); if (!el) return; e.preventDefault(); const to = el.dataset.wid; if (to === dragId) return; const [item] = layout.splice(layout.findIndex((x) => x.id === dragId), 1); layout.splice(layout.findIndex((x) => x.id === to), 0, item); dragId = null; save(); build(); });
  const onResize = debounce(() => { if (last) build(); }, 200); addEventListener('resize', onResize);
  (async () => {
    try { layout = normalize((await api('GET', '/api/layout')) || defaultLayout()); } catch { layout = defaultLayout(); }
    await load(); build(); loadTop();
  })();
  const unsubs = [Live.on('stats', (p) => { merge(p); draw(); }), Live.on('containers', (m) => { liveStats = m; drawTop(); })];
  return () => { alive = false; unsubs.forEach((u) => u()); clearInterval(timer2); cancelAnimationFrame(raf); removeEventListener('resize', onResize); };
}

// ======================================================================= schijven: elk deel apart
const PCOL = ['#6366F1', '#38BDF8', '#818CF8', '#0EA5E9', '#A78BFA', '#7DD3FC'];
function disksTab(body) {
  body.innerHTML = `<div class="card">${skel(4)}</div>`;
  (async () => {
    let disks; try { disks = await api('GET', '/api/server/disks'); } catch (e) { body.innerHTML = errorBox('Kon de schijven niet lezen', e.message); return; }
    if (!disks.length) { body.innerHTML = `<div class="card">${emptyState('disk', 'Geen schijven gevonden', '')}</div>`; return; }
    const total = disks.reduce((a, d) => a + d.size, 0);
    body.innerHTML = `<p class="muted small" style="margin:0 2px 12px">${disks.length} ${disks.length === 1 ? 'schijf' : 'schijven'} · ${fmtBytes(total)} in totaal. Elke kleur is een deel (partitie) van de schijf.</p><div class="grid two">` + disks.map((d) => {
      let ci = 0;
      const segs = []; const rows = [];
      for (const p of d.parts) {
        if (p.lvm) {
          for (const v of p.lvm.volumes) { const c = PCOL[ci++ % PCOL.length]; segs.push({ size: v.size, used: v.used, c, label: v.mount || v.name }); rows.push(partRow({ ...v, name: v.name, role: `LVM-volume in ${p.name}` }, c, true)); }
          if (p.lvm.free > 1e9) { segs.push({ size: p.lvm.free, c: 'var(--line-2)', label: 'vrij in LVM' }); rows.push(`<div class="part sub"><span class="sw" style="--c:var(--line-2)"></span><b>Vrije ruimte in LVM</b><span class="v">${fmtBytes(p.lvm.free)}</span><small>Nog niet aan een volume gegeven. Uitbreiden: <code>sudo lvextend -r -l +100%FREE ${esc(p.lvm.volumes[0] ? `/dev/${p.lvm.volumes[0].name}` : '')}</code></small></div>`); }
          rows.splice(rows.length - p.lvm.volumes.length - (p.lvm.free > 1e9 ? 1 : 0), 0, `<div class="part"><span class="sw" style="--c:transparent;border:2px solid var(--p)"></span><b>${esc(p.name)} · ${esc(p.role || 'LVM')}</b><span class="v">${fmtBytes(p.size)}</span><small>Bevat ${p.lvm.volumes.length} ${p.lvm.volumes.length === 1 ? 'volume' : 'volumes'}</small></div>`);
        } else { const c = p.unused ? 'var(--faint)' : PCOL[ci++ % PCOL.length]; segs.push({ size: p.size, used: p.used, c, label: p.mount || p.label || p.name }); rows.push(partRow(p, c)); }
      }
      if (d.unallocated > 1e9) { segs.push({ size: d.unallocated, c: 'transparent', label: 'niet ingedeeld', dashed: true }); rows.push(`<div class="part"><span class="sw" style="--c:transparent;border:1.5px dashed var(--faint)"></span><b>Niet ingedeelde ruimte</b><span class="v">${fmtBytes(d.unallocated)}</span><small>Hoort bij geen enkel deel – kan je nog gebruiken voor een nieuw deel.</small></div>`); }
      return `<div class="card"><div class="row"><div class="ib ${d.rotational ? 's' : ''}">${icon('disk')}</div><div class="grow"><h3>${esc(d.name)}${d.model ? ` · <span class="muted" style="font-weight:550">${esc(d.model)}</span>` : ''}</h3><p class="sub">${fmtBytes(d.size)} · ${d.rotational ? 'harde schijf (HDD)' : 'SSD'}${d.removable ? ' · verwijderbaar' : ''} · ${d.parts.length} ${d.parts.length === 1 ? 'deel' : 'delen'}</p></div></div>
        <div class="disk-map">${segs.map((s) => `<div style="flex:${Math.max(s.size / d.size, 0.012)};background:${s.c};${s.dashed ? 'border:1.5px dashed var(--faint);color:var(--muted)' : ''}" title="${esc(s.label)} · ${fmtBytes(s.size)}">${s.used != null && s.size ? `<div class="used" style="width:${Math.min(100, (s.used / s.size) * 100)}%"></div>` : ''}<span>${s.size / d.size > 0.12 ? esc(s.label) : ''}</span></div>`).join('')}</div>
        ${rows.join('')}</div>`;
    }).join('') + '</div>';
  })();
}
function partRow(p, c, sub = false) {
  const has = p.used != null && p.free != null; const tot = has ? p.used + p.free : 0; const pc = tot ? (p.used / tot) * 100 : 0;
  const what = p.mount === '/' ? 'Systeem en alles daarop (sites, Docker, OpenCloud…)' : p.role || (p.unused ? 'Niet in gebruik (niet gekoppeld)' : p.fs === 'swap' ? 'Swap' : '');
  return `<div class="part ${sub ? 'sub' : ''}"><span class="sw" style="--c:${c}"></span><b>${esc(p.mount || p.label || p.name)}${p.mount && p.label ? ` <span class="faint" style="font-weight:500">(${esc(p.label)})</span>` : ''}</b><span class="v">${has ? `${fmtBytes(p.free)} vrij` : fmtBytes(p.size)}</span>
    <small>${esc(p.name)}${p.fs ? ` · ${esc(p.fs)}` : ''} · ${fmtBytes(p.size)}${what ? ` · ${esc(what)}` : ''}${has ? ` · ${fmtBytes(p.used)} gebruikt (${Math.round(pc)}%)` : ''}</small>${has ? meter(pc, useCls(pc) || (sub ? 's' : '')) : ''}</div>`;
}

// ======================================================================= processen
function procTab(body) {
  let sort = 'cpu', q = '', list = [];
  body.classList.add('fitbody');
  body.innerHTML = `<div class="card table-card" style="flex:1"><div class="row" style="padding:10px 12px;flex-wrap:wrap;border-bottom:1px solid var(--line)"><label class="sbox sm grow" style="max-width:340px">${icon('search', 'sm')}<input data-q placeholder="Zoek een proces"></label><span class="faint small" data-n></span><span class="grow"></span><span class="dot pulse"></span><span class="small muted">elke 3 s</span></div>
    <div class="tscroll"><table class="proc-table"><thead><tr><th data-s="name">Proces</th><th class="hide-m">Gebruiker</th><th class="r" data-s="cpu">CPU</th><th class="r" data-s="mem">Geheugen</th><th class="hide-m r">PID</th></tr></thead><tbody data-rows><tr><td colspan="5">${skel(6, { avatar: false })}</td></tr></tbody></table></div></div>`;
  const draw = () => {
    const l = list.filter((p) => !q || `${p.name} ${p.cmd}`.toLowerCase().includes(q)).sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : b[sort] - a[sort]));
    $('[data-n]', body).textContent = `${l.length} processen`;
    $$('[data-s]', body).forEach((th) => { th.style.color = th.dataset.s === sort ? 'var(--p)' : ''; });
    $('[data-rows]', body).innerHTML = l.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="ellipsis faint" style="font-size:11.5px;max-width:52vw">${esc(p.cmd)}</div></td><td class="hide-m muted">${esc(p.user)}</td><td class="r"><b style="color:${p.cpu > 80 ? 'var(--bad)' : p.cpu > 50 ? 'var(--warnT)' : 'inherit'}">${p.cpu.toFixed(1).replace('.', ',')}%</b></td><td class="r">${fmtBytes(p.mem)}</td><td class="hide-m r faint">${p.pid}</td></tr>`).join('');
  };
  const load = async () => { if (document.hidden) return; try { list = await api('GET', '/api/server/processes'); draw(); } catch (e) { $('[data-rows]', body).innerHTML = `<tr><td colspan="5">${errorBox('Processen niet gelezen', e.message)}</td></tr>`; } };
  $('[data-q]', body).addEventListener('input', debounce((e) => { q = e.target.value.toLowerCase(); draw(); }, 120));
  body.addEventListener('click', (e) => { const th = e.target.closest('[data-s]'); if (th) { sort = th.dataset.s; draw(); } });
  load(); const t = setInterval(load, 3000);
  return () => { clearInterval(t); body.classList.remove('fitbody'); };
}

// ======================================================================= onderhoud
const HS_ICON = { ok: 'tick', warn: 'alert', bad: 'x', off: 'minus' };
const when = (t) => (t ? `${ago(t)}` : 'nog nooit');
function maintTab(body) {
  let data = null, alive = true, jobPoll = null;
  body.innerHTML = `<section class="card" style="margin-bottom:12px"><div class="card-head"><h3>${icon('shield')}Gezondheidscheck</h3><span class="small faint" data-hwhen></span><button class="btn sm pri" data-health>${icon('refresh', 'sm')}Alles nakijken</button></div><div class="health" data-checks>${Array.from({ length: 7 }, () => '<div class="hc"><span class="skel" style="width:24px;height:24px;border-radius:50%"></span><span class="grow"><span class="skel l1" style="display:block"></span></span></div>').join('')}</div></section>
    <div class="maint-grid">
      <section class="card mact" data-c="updates"><div class="card-head"><h3>${icon('download')}Systeemupdates</h3><span data-upill></span></div><div data-upd>${skel(2, { avatar: false })}</div></section>
      <section class="card mact" data-c="cleanup"><div class="card-head"><h3>${icon('trash')}Opruimen</h3><span class="small faint" data-clwhen></span></div><div data-clean>${skel(4, { avatar: false })}</div></section>
      <section class="card mact" data-c="logs"><div class="card-head"><h3>${icon('log')}Logs bekijken</h3></div>
        <div class="row" style="flex-wrap:wrap"><select data-src style="flex:1;min-width:160px;width:auto"><option value="systeem">Systeem (journal)</option></select><label class="check" style="margin:0"><input type="checkbox" data-err> Enkel fouten</label><button class="btn sm" data-logs>${icon('refresh', 'sm')}Tonen</button></div>
        <pre class="log" data-logbox style="max-height:300px;min-height:120px">Kies een bron en klik op Tonen.</pre></section>
      <section class="card mact" data-c="reboot"><div class="card-head"><h3>${icon('power')}Server herstarten</h3><span class="small faint" data-rbwhen></span></div>
        <p class="small muted">Alles gaat 1 à 2 minuten offline (sites, OpenCloud, dit paneel) en start daarna vanzelf terug op.</p>
        <div class="note s" style="margin:4px 0 0">${icon('info')}<span>Na een stroomuitval start je server vanzelf terug op als in het BIOS "Restore on AC power loss" op <b>Power On</b> staat.</span></div>
        <div class="mact-foot"><span class="last" data-rbreq></span><button class="btn danger" data-reboot>${icon('power', 'sm')}Herstarten…</button></div></section>
      <section class="card mact" data-c="oc"><div class="card-head"><h3>${icon('cloud')}OpenCloud</h3></div><div data-oc>${skel(2, { avatar: false })}</div></section>
    </div>`;

  // ---------------------------------------------------------------- algemene gegevens
  async function load() {
    try { data = await api('GET', '/api/maint'); } catch (e) { $('[data-checks]', body).innerHTML = errorBox('Onderhoud niet beschikbaar', e.message); return; }
    if (!alive) return;
    drawHealth(); drawUpdates();
    $('[data-clwhen]', body).textContent = `laatst: ${when(data.last.cleanup)}`;
    $('[data-rbwhen]', body).textContent = `laatst: ${when(data.last.reboot)}`;
    $('[data-rbreq]', body).innerHTML = data.updates && data.updates.rebootRequired ? `<span class="tag w">${icon('alert', 'xs')}Herstart nodig na updates</span>` : '';
    if (data.job && !jobPoll) followJob(data.job.id, data.job.kind === 'cleanup' ? $('[data-clean]', body) : $('[data-upd]', body));
  }
  function drawHealth() {
    const h = data.health;
    $('[data-hwhen]', body).textContent = data.healthBusy ? 'bezig met nakijken…' : `laatst nagekeken ${when(h.at)}`;
    $('[data-health]', body).disabled = !!data.healthBusy;
    $('[data-checks]', body).innerHTML = h.checks.map((c) => `<div class="hc ${c.running ? '' : c.state}"><span class="hs">${c.running ? '<span class="spinner" style="width:12px;height:12px"></span>' : icon(HS_ICON[c.state] || 'minus')}</span><span class="grow" style="min-width:0"><b>${esc(c.label)}</b><small>${esc(c.text || '')}</small><span class="when">${c.at ? `gecontroleerd ${esc(ago(c.at))}` : ''}</span></span></div>`).join('');
  }
  function drawUpdates(showList) {
    const u = data.updates; const el = $('[data-upd]', body);
    const pill = $('[data-upill]', body);
    if (!u) { pill.innerHTML = '<span class="pill">onbekend</span>'; el.innerHTML = `<p class="small muted">Nog niet gecontroleerd.</p><div class="mact-foot"><span class="last">laatst gezocht: nog nooit</span><button class="btn sm" data-ucheck>${icon('search', 'sm')}Zoeken</button></div>`; return; }
    pill.innerHTML = u.count ? `<span class="pill ${u.security ? 'warn' : 'p'}">${u.count} beschikbaar</span>` : '<span class="pill ok">up-to-date</span>';
    el.innerHTML = `<div class="row" style="gap:16px;align-items:baseline"><span class="wbig num" data-ucount>${u.count}</span><span class="small muted">${u.count === 1 ? 'update' : 'updates'}${u.security ? ` · <b style="color:var(--warnT)">${u.security} voor veiligheid</b>` : ''}</span></div>
      ${u.rebootRequired ? `<div class="note w" style="margin:8px 0 0">${icon('alert')}<span>Een vorige update vraagt een herstart van de server.</span></div>` : ''}
      ${u.count ? `<details class="more" ${showList ? 'open' : ''}><summary>Lijst bekijken</summary><div class="upd-list">${u.list.map((x) => `<div class="u">${x.security ? `<span class="tag w">${icon('shield', 'xs')}</span>` : '<span class="tag n">·</span>'}<b>${esc(x.name)}</b><span class="v mono">${esc(x.from)} → ${esc(x.to)}</span></div>`).join('')}</div></details>` : ''}
      <div class="mact-foot"><span class="last">gezocht ${when(u.at)} · geïnstalleerd ${when(data.last.updatesInstall)}</span><button class="btn sm" data-ucheck>${icon('refresh', 'sm')}Opnieuw zoeken</button>${u.count ? `<button class="btn sm pri" data-uinstall>${icon('download', 'sm')}Installeren</button>` : ''}</div>
`;
  }
  // live uitvoer van een onderhoudstaak volgen
  function followJob(id, box, onDone) {
    let logEl = $('.job-log', box);
    if (!logEl) { box.insertAdjacentHTML('beforeend', '<pre class="log job-log" style="max-height:260px;margin-top:8px" aria-live="polite"></pre>'); logEl = box.lastElementChild; }
    logEl.textContent = '';
    box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    let from = 0;
    const tick = async () => {
      let j; try { j = await api('GET', `/api/maint/jobs/${id}?from=${from}`); } catch { jobPoll = setTimeout(tick, 1500); return; }
      if (!alive) return;
      if (j.log) { const atEnd = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 20; logEl.textContent += j.log; from = j.logLen; if (atEnd) logEl.scrollTop = logEl.scrollHeight; }
      if (j.status === 'running') { jobPoll = setTimeout(tick, 700); return; }
      jobPoll = null;
      logEl.insertAdjacentHTML('beforeend', `
<span class="${j.status === 'ok' ? 'lok' : 'le'}">${j.status === 'ok' ? '✓ Klaar' : `✗ Mislukt: ${esc(j.error || '')}`}</span>`); logEl.scrollTop = logEl.scrollHeight;
      toast(j.status === 'ok' ? `Klaar: ${j.title}` : `Mislukt: ${j.error || j.title}`, j.status === 'ok' ? { icon: 'tick' } : { err: true });
      if (onDone) onDone(j); else { await load(); loadClean(); }
    };
    tick();
  }
  // ---------------------------------------------------------------- opruimen
  let clean = null;
  async function loadClean() {
    const el = $('[data-clean]', body);
    try { clean = await api('GET', '/api/maint/cleanup'); } catch (e) { el.innerHTML = errorBox('Opruimen niet beschikbaar', e.message); return; }
    if (!alive) return;
    el.innerHTML = `${clean.items.map((it) => `<label class="cl-row"><input type="checkbox" data-ci="${it.id}" ${it.size > 50e6 && it.id !== 'backups' ? 'checked' : ''} ${it.size ? '' : 'disabled'} style="width:18px;height:18px;accent-color:var(--p)"><span class="grow"><b>${esc(it.label)}</b><small>${esc(it.desc)}</small></span><span class="sz">${fmtBytes(it.size)}</span></label>`).join('')}
      <div class="mact-foot"><span class="last" data-cltot></span><button class="btn sm pri" data-doclean>${icon('trash', 'sm')}Opruimen</button></div>`;
    sel();
  }
  function sel() { if (!clean) return; const ids = $$('[data-ci]:checked', body).map((x) => x.dataset.ci); const tot = clean.items.filter((x) => ids.includes(x.id)).reduce((a, x) => a + x.size, 0); $('[data-cltot]', body).textContent = ids.length ? `${fmtBytes(tot)} vrijmaken` : 'Niets gekozen'; $('[data-doclean]', body).disabled = !ids.length; }
  body.addEventListener('change', (e) => { if (e.target.closest('[data-ci]')) sel(); });
  // ---------------------------------------------------------------- logs
  (async () => { try { const s = await api('GET', '/api/maint/logs/sources'); $('[data-src]', body).innerHTML = s.map((x) => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join(''); } catch { /* */ } })();
  const beTime = (l) => l.replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/, (m, y, mo, d, t) => `${d}/${mo}/${y} ${t}`);
  async function loadLogs() {
    const box = $('[data-logbox]', body); box.textContent = 'Laden…';
    try {
      const r = await api('GET', `/api/maint/logs?source=${encodeURIComponent($('[data-src]', body).value)}&errors=${$('[data-err]', body).checked ? 1 : 0}`);
      const lines = r.text.split('\n').filter(Boolean).map(beTime);
      box.innerHTML = lines.length ? lines.map((l) => `<span class="${/error|fout|fail|fatal|panic|crit/i.test(l) ? 'le' : /warn|let op/i.test(l) ? 'lw' : ''}">${esc(l)}</span>`).join('\n') : 'Geen regels gevonden.';
      box.scrollTop = box.scrollHeight;
    } catch (e) { box.textContent = e.message; }
  }
  // ---------------------------------------------------------------- OpenCloud
  (async () => {
    const el = $('[data-oc]', body);
    try { const o = await api('GET', '/api/server/opencloud');
      if (!o.found) { el.innerHTML = '<p class="muted small">Geen OpenCloud-container gevonden op je server.</p>'; return; }
      el.innerHTML = `<div class="row"><span class="pill ${o.running ? 'up' : 'down'}">${o.running ? 'draait' : 'staat uit'}</span><span class="faint small">${esc(o.status || '')}</span></div><ul class="rows" style="margin-top:6px">
        ${o.size != null ? `<li><span>Gebruikt</span><b>${fmtBytes(o.size)}</b></li>` : ''}${o.files != null ? `<li><span>Bestanden</span><b>${o.files.toLocaleString('nl-BE')}</b></li>` : ''}
        ${o.dataDir ? `<li><span>Opslag op de server</span><b class="mono" style="font-size:12px">${esc(o.dataDir)}</b></li>` : ''}<li><span>Image</span><b class="mono" style="font-size:12px">${esc(o.image || '')}</b></li></ul>
        ${o.domain ? `<a class="btn sm" style="margin-top:8px" href="https://${esc(o.domain)}" target="_blank" rel="noopener">${icon('ext', 'sm')}${esc(o.domain)} openen</a>` : ''}`;
    } catch (e) { el.innerHTML = errorBox('OpenCloud niet uitgelezen', e.message); }
  })();

  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-health]')) { e.target.closest('[data-health]').disabled = true; try { await api('POST', '/api/maint/health'); setTimeout(load, 300); } catch (x) { fail(x); } return; }
    if (e.target.closest('[data-ucheck]')) { try { const r = await api('POST', '/api/maint/updates/check'); followJob(r.job, $('[data-c="updates"]', body)); } catch (x) { fail(x); } return; }
    if (e.target.closest('[data-uinstall]')) {
      if (!(await confirmSheet(`${data.updates.count} update${data.updates.count === 1 ? '' : 's'} installeren op je server? Dit kan enkele minuten duren. Wordt Docker zelf bijgewerkt, dan is het paneel even weg en komt het vanzelf terug.`, { title: 'Updates installeren?', ok: 'Installeren' }))) return;
      try { const r = await api('POST', '/api/maint/updates/install'); followJob(r.job, $('[data-c="updates"]', body)); } catch (x) { fail(x); } return;
    }
    if (e.target.closest('[data-doclean]')) {
      const ids = $$('[data-ci]:checked', body).map((x) => x.dataset.ci); if (!ids.length) return;
      const names = clean.items.filter((x) => ids.includes(x.id)).map((x) => x.label.toLowerCase());
      if (!(await confirmSheet(`Dit wordt gewist: ${names.join(', ')}. Je sites, databases en bestanden blijven staan.`, { title: 'Opruimen?', ok: 'Opruimen' }))) return;
      try { const r = await api('POST', '/api/maint/cleanup', { items: ids }); followJob(r.job, $('[data-c="cleanup"]', body)); } catch (x) { fail(x); } return;
    }
    if (e.target.closest('[data-logs]')) { loadLogs(); return; }
    if (e.target.closest('[data-reboot]')) {
      if (!(await confirmSheet('Je server herstart nu. Alles is 1 à 2 minuten offline (ook dit paneel). Je krijgt een melding als hij terug is.', { title: 'Server herstarten?', ok: 'Ja, herstarten', danger: true }))) return;
      if (!(await confirmSheet('Echt zeker? Lopende downloads, uploads en terminalsessies worden afgebroken.', { title: 'Laatste bevestiging', ok: 'Herstarten', danger: true }))) return;
      try { await api('POST', '/api/server/reboot'); rebootWait(); } catch (x) { fail(x); }
    }
  });
  load(); loadClean();
  const un = Live.on('maint', debounce(() => { if (!jobPoll) load(); }, 400));
  return () => { alive = false; un(); clearTimeout(jobPoll); };
}
function rebootWait() {
  const ov = document.createElement('div');
  ov.className = 'login'; ov.style.cssText = 'position:fixed;inset:0;z-index:2000';
  ov.innerHTML = `<div class="login-box"><div class="fid" style="border-color:var(--warn);color:var(--warn);box-shadow:0 0 0 8px var(--warnS)">${icon('power')}</div><h1>Server herstart…</h1><p data-w>Even geduld. Deze pagina komt vanzelf terug.</p><div class="prog ind" style="max-width:260px;margin:0 auto"><i></i></div></div>`;
  document.body.appendChild(ov);
  const t0 = Date.now(); let wentDown = false;
  const iv = setInterval(async () => {
    const s = Math.round((Date.now() - t0) / 1000); $('[data-w]', ov).textContent = `${s} seconden… ${wentDown ? 'aan het opstarten' : 'afsluiten'}`;
    try { const r = await fetch('/api/version', { cache: 'no-store' }); if (r.ok && wentDown) { clearInterval(iv); location.reload(); } } catch { wentDown = true; }
    if (s > 15 && !wentDown) wentDown = true;
    if (s > 420) { clearInterval(iv); $('[data-w]', ov).textContent = 'Het duurt langer dan normaal. Kijk of je server aan staat.'; }
  }, 3000);
}

// ======================================================================= terminal
function termTab(body) { return termPanel(body).cleanup; }
export { T };
