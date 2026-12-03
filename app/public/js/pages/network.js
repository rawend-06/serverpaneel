/* Netwerk: verbinding (kaart, kabel, snelheid, IP, gateway, DNS), live verkeer + totalen, internet (publiek IP, ping, pakketverlies),
   domeinen (DuckDNS → je IP, https-certificaat, poort 80/443), diensten/poorten en toestellen op je netwerk – als kaarten met statuskleurtjes.
   Gebruikt door de pagina Netwerk én het tabblad Netwerk op de serverpagina. */
import { $, $$, esc, icon, api, toast, fail, prompt, ago, debounce, fmtBytes, mbsTxt, measuredAt, skel, errorBox, emptyState } from '../core.js';
import * as Live from '../live.js';
import { line } from '../charts.js';

const nl = (n, d = 1) => Number(n || 0).toLocaleString('nl-BE', { minimumFractionDigits: d, maximumFractionDigits: d });
const gbTxt = (b) => (b >= 1e9 ? `${nl(b / 1e9, b >= 1e11 ? 0 : 1)} GB` : `${nl(b / 1e6, 0)} MB`);
const mbs = (v) => `${nl(v / 1e6, v < 1e7 ? 2 : 1)} MB/s`;
const TYPE_ICON = { phone: 'M8 2h8a2 2 0 012 2v16a2 2 0 01-2 2H8a2 2 0 01-2-2V4a2 2 0 012-2zM11 18h2', tablet: 'M6 2h12a2 2 0 012 2v16a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2zM11 18h2', laptop: 'M4 5h16v11H4zM2 19h20', pc: 'M3 4h18v12H3zM8 20h8M12 16v4', tv: 'M3 5h18v12H3zM8 21h8M12 17v4', server: 'M3 4h18v7H3zM3 13h18v7H3zM7 7.5h.01M7 16.5h.01', game: 'M6 9h12a4 4 0 010 8l-2-2H8l-2 2a4 4 0 010-8zM8 12v2M7 13h2M16 12h.01', speaker: 'M6 3h12v18H6zM12 14a2 2 0 100 4 2 2 0 000-4zM12 7h.01', printer: 'M6 9V3h12v6M6 18H4v-7h16v7h-2M6 14h12v7H6z', router: 'M3 14h18v6H3zM7 17h.01M11 17h.01M8 10a6 6 0 018 0M5 7a10 10 0 0114 0', iot: 'M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M12 8a4 4 0 100 8 4 4 0 000-8z', unknown: 'M12 17h.01M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 2a10 10 0 100 20 10 10 0 000-20z' };
const TYPE_NAME = { phone: 'gsm', tablet: 'tablet', laptop: 'laptop', pc: 'computer', tv: 'tv', server: 'server', game: 'spelconsole', speaker: 'slimme speaker', printer: 'printer', router: 'router', iot: 'slim toestel', unknown: '' };
const dot = (s) => `<span class="dot ${s === 'ok' ? '' : s === 'warn' ? 'w' : s === 'bad' ? 'b' : 'n'}"></span>`;

export default async function networkPage(root, ctx) {
  ctx.layout('all', 'net');
  root.innerHTML = `<div class="srv-page fill"><div class="top"><a class="iconbtn back" href="#/meer" aria-label="Terug">${icon('left')}</a><div class="ib hero">${icon('wifi')}</div><div class="grow"><h1>Netwerk</h1><p>Verbinding, internet, domeinen, poorten en toestellen · snelheden in MB/s (1 MB/s = 8 Mbit/s)</p></div></div><div class="srv-body" data-net></div></div>`;
  ctx.setFab(null, { hide: true });
  return networkPanel($('[data-net]', root));
}

export function networkPanel(body) {
  let alive = true; const unsubs = []; const timers = [];
  const hist = { t: [], rx: [], tx: [] };
  let st = null, devs = null, q = '', sort = 'naam', speed = null;
  body.innerHTML = `<div class="net-grid">
    <section class="card span-4" data-c="conn"><div class="card-head"><h3>${icon('plug')}Verbinding</h3><span data-conn-pill></span></div><div data-conn>${skel(3, { avatar: false })}</div></section>
    <section class="card span-8 chart-card" data-c="live"><div class="chart-top"><div class="ct-l"><h3>${icon('activity', 'sm')}Verkeer nu <span class="unit">MB/s</span></h3><div class="chart-now" data-now>–</div></div><div class="legend"><span><i class="lk" style="--c:var(--c-down)"></i>Download</span><span><i class="lk" style="--c:var(--c-up)"></i>Upload</span></div></div>
      <div data-chart style="min-height:150px"></div><div class="kvs three" style="margin-top:10px" data-traffic></div></section>
    <section class="card span-4" data-c="inet"><div class="card-head"><h3>${icon('globe')}Internet</h3><span data-inet-pill></span></div><div data-inet>${skel(3, { avatar: false })}</div></section>
    <section class="card span-8" data-c="dom"><div class="card-head"><h3>${icon('lock')}Domeinen en https</h3><button class="btn sm ghost" data-recheck>${icon('refresh', 'sm')}Opnieuw nakijken</button></div><div data-dom>${skel(3)}</div></section>
    <section class="card span-6" data-c="svc"><div class="card-head"><h3>${icon('box')}Diensten en poorten</h3><a class="btn sm" data-ost target="_blank" rel="noopener" hidden>${icon('speed', 'sm')}OpenSpeedTest</a></div><div data-svc>${skel(4)}</div></section>
    <section class="card span-6" data-c="dev"><div class="card-head"><h3>${icon('wifi')}Toestellen in je netwerk <span class="muted small" data-count></span></h3><button class="btn sm ghost" data-refresh title="Namen opnieuw zoeken">${icon('refresh', 'sm')}</button></div>
      <div class="row wrap" style="margin-bottom:8px"><label class="sbox sm grow" style="min-width:160px">${icon('search', 'sm')}<input data-q placeholder="Zoek op naam of IP" aria-label="Zoek toestel"></label><div class="seg" role="group" aria-label="Sorteren"><button data-sort="naam" class="on">Naam</button><button data-sort="ip">IP</button><button data-sort="nieuw">Nieuw</button></div></div>
      <div class="dev-list" data-devs>${skel(4)}</div></section>
  </div>`;

  // ---------------------------------------------------------------- verbinding + internet
  async function loadStatus() {
    try { [st, speed] = await Promise.all([api('GET', '/api/network/status'), api('GET', '/api/network').catch(() => null)]); }
    catch (e) { $('[data-conn]', body).innerHTML = errorBox('Netwerk niet uitgelezen', e.message); return; }
    if (!alive) return;
    const i = st.iface; const cable = i && i.kind === 'kabel';
    const linkState = !i ? 'bad' : !i.up ? 'bad' : i.speed && i.speed < 1000 ? 'warn' : (i.rxErrors + i.txErrors) > 100 ? 'warn' : 'ok';
    $('[data-conn-pill]', body).innerHTML = `<span class="pill ${linkState === 'ok' ? 'ok' : linkState === 'warn' ? 'warn' : 'bad'}">${!i ? 'geen kaart' : !i.up ? 'geen verbinding' : linkState === 'ok' ? 'goed' : 'let op'}</span>`;
    $('[data-conn]', body).innerHTML = i ? `<div class="kvs">
        <div><small>Netwerkkaart</small><b>${esc(i.name)}${i.driver ? ` <span class="muted small">${esc(i.driver === 'r8169' ? 'Realtek' : i.driver)}</span>` : ''}</b></div>
        <div><small>${cable ? 'Kabel' : 'Soort'}</small><b>${dot(i.up ? 'ok' : 'bad')}${cable ? (i.up ? 'ja, aangesloten' : 'niet aangesloten') : i.kind === 'wifi' ? 'wifi' : i.kind}</b></div>
        <div title="${i.duplex ? `${esc(i.duplex)} duplex` : ''}"><small>Linksnelheid</small><b>${dot(!i.speed ? 'off' : i.speed < 1000 || (i.duplex && i.duplex !== 'full') ? 'warn' : 'ok')}${i.speed ? `${i.speed} Mb/s` : '–'}</b></div>
        <div><small>Lokaal IP</small><b>${esc(st.lanIp || '–')}</b></div>
        <div><small>Gateway (modem)</small><b>${esc(st.gateway || '–')}</b></div>
        <div><small>DNS</small><b title="${esc(st.dns.join(', '))}">${esc(st.dns.slice(0, 2).join(', ') || '–')}</b></div>
      </div>
      ${i.speed && i.speed < 1000 ? `<div class="note w" style="margin:10px 0 0">${icon('alert')}<span>De kabel werkt maar op ${i.speed} Mb/s (max ${nl(i.speed / 8, 0)} MB/s). Probeer een andere kabel (Cat5e/Cat6) of poort op de modem.</span></div>` : ''}
      ${(i.rxErrors + i.txErrors) > 100 ? `<div class="note w" style="margin:10px 0 0">${icon('alert')}<span>${i.rxErrors + i.txErrors} fouten op de kabel sinds de laatste herstart. Wissel de kabel.</span></div>` : `<p class="small faint" style="margin-top:8px">${i.rxErrors + i.txErrors} fouten op de kabel · MTU ${i.mtu || '–'} · ${esc((i.mac || '').toUpperCase())}</p>`}`
      : emptyState('plug', 'Geen netwerkkaart gevonden', 'De kaart van je server kon niet uitgelezen worden.', '', true);
    // verkeer
    const t = st.traffic;
    $('[data-traffic]', body).innerHTML = `<div><small>Vandaag ↓ / ↑</small><b>${gbTxt(t.today.rx)} <span class="muted small">/ ${gbTxt(t.today.tx)}</span></b></div><div><small>Deze maand ↓ / ↑</small><b>${gbTxt(t.month.rx)} <span class="muted small">/ ${gbTxt(t.month.tx)}</span></b></div><div><small>Gemeten sinds</small><b>${new Date(t.since).toLocaleDateString('nl-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })}</b></div>`;
    // internet
    const p = st.pings || {}; const g = p.gateway, n = p.internet;
    const pst = (x, good, ok) => (!x || x.got === 0 ? 'bad' : x.loss > 5 ? 'warn' : x.avg != null && x.avg > ok ? 'warn' : x.avg != null && x.avg <= good ? 'ok' : 'ok');
    const loss = Math.max(g ? g.loss : 0, n ? n.loss : 0);
    const inetState = !n || n.got === 0 ? 'bad' : loss > 2 || (n.avg || 0) > 80 ? 'warn' : 'ok';
    $('[data-inet-pill]', body).innerHTML = `<span class="pill ${inetState === 'ok' ? 'ok' : inetState === 'warn' ? 'warn' : 'bad'}">${inetState === 'ok' ? 'online' : inetState === 'warn' ? 'traag of onstabiel' : 'geen internet'}</span>`;
    const sp = speed && speed.speed; const plan = (speed && speed.plan) || { downMbit: 100, upMbit: 10 };
    $('[data-inet]', body).innerHTML = `<div class="kvs">
        <div><small>Publiek IP</small><b>${esc(st.publicIp || '–')}</b></div>
        <div><small>Pakketverlies</small><b>${dot(loss > 5 ? 'bad' : loss > 0 ? 'warn' : 'ok')}${loss} %</b></div>
        <div><small>Ping modem</small><b>${dot(pst(g, 3, 10))}${g && g.avg != null ? `${nl(g.avg, 1)} ms` : g ? 'geen antwoord' : '–'}</b></div>
        <div><small>Ping internet (1.1.1.1)</small><b>${dot(pst(n, 25, 80))}${n && n.avg != null ? `${nl(n.avg, 0)} ms` : n ? 'geen antwoord' : '–'}</b></div>
      </div>
      <div class="row" style="margin-top:12px;gap:12px;align-items:center">
        <div class="grow" style="min-width:0"><b style="font-size:15px" class="num">${sp ? `${nl(sp.down / 1e6, 0)} <span class="muted small">/ ${nl(sp.up / 1e6, 1)} Mbit/s</span>` : 'Nog niet gemeten'}</b><div class="small muted ellipsis">${sp ? `${mbsTxt(sp.down)} · ${Math.round((sp.down / 1e6 / plan.downMbit) * 100)}% van je ${plan.downMbit} Mbit/s · ${esc(measuredAt(sp.at))}` : 'Snelheidstest via speedtest.net (± 30 s)'}</div>${speed && speed.speedError ? `<div class="speed-err" style="margin-top:4px">${icon('alert', 'sm')}Laatste meting mislukt: ${esc(speed.speedError.error)}</div>` : ''}</div>
        <button class="btn sm" data-speedrun ${speed && speed.speedBusy ? 'disabled' : ''}>${speed && speed.speedBusy ? '<span class="spinner"></span>Meten…' : `${icon('speed', 'sm')}Meten`}</button>
      </div>
      ${p.gateway && p.gateway.how === 'tcp' ? '<p class="tiny faint" style="margin-top:8px">Ping is niet toegelaten in de container: gemeten met een TCP-verbinding (zelfde idee).</p>' : ''}`;
    // diensten
    const svc = st.services; const ost = $('[data-ost]', body);
    const sp2 = svc.speedtest || {}; ost.hidden = false;
    // paneel thuis via een IP geopend? Dan is dat IP zeker bereikbaar: gebruik het voor de link
    const here = /^(192\.168|10)\.\d+\.\d+$|^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) ? location.hostname : '';
    if (sp2.url && !sp2.domain && here && sp2.port) sp2.url = `http://${here}:${sp2.port}`;
    if (sp2.url) { ost.href = sp2.url; ost.target = '_blank'; ost.innerHTML = `${icon('speed', 'sm')}OpenSpeedTest`; ost.title = sp2.domain ? `OpenSpeedTest via ${sp2.domain} (werkt overal)` : `OpenSpeedTest op poort ${sp2.port} (werkt thuis of via Tailscale; geef hem een domein om het overal te gebruiken)`; }
    else if (sp2.installed) { ost.href = sp2.site ? `#/sites/${encodeURIComponent(sp2.site)}` : '#/containers'; ost.removeAttribute('target'); ost.innerHTML = `${icon('alert', 'sm')}OpenSpeedTest staat uit`; ost.title = 'De container draait niet: start hem opnieuw'; }
    else { ost.href = '#/apps?app=openspeedtest'; ost.removeAttribute('target'); ost.innerHTML = `${icon('download', 'sm')}OpenSpeedTest installeren`; ost.title = 'Nog niet geïnstalleerd: met één klik via de Apps-winkel'; }
    const lan = st.lanIp;
    $('[data-svc]', body).innerHTML = svc.list.length ? svc.list.map((s) => `<div class="nrow"><span class="nw-ic">${icon(/caddy/i.test(s.image) ? 'lock' : /speedtest/i.test(s.image + s.name) ? 'speed' : /printer|cups/i.test(s.name) ? 'printer' : s.name === 'serverpaneel' ? 'server' : 'box', 'sm')}</span><span class="grow"><b>${esc(s.name)}</b><small>${esc(s.image)}</small></span><span class="end">${s.ports.length ? s.ports.map((x) => (lan && x.proto === 'tcp' && ![443].includes(x.host) ? `<a class="port" href="${x.host === 80 ? `http://${esc(lan)}` : `http://${esc(lan)}:${x.host}`}" target="_blank" rel="noopener" title="Poort ${x.host} op je server → ${x.container} in de container">${x.host}</a>` : `<span class="port" title="${x.host} → ${x.container}/${x.proto}">${x.host}${x.proto === 'udp' ? '/udp' : ''}</span>`)).join(' ') : '<span class="tiny faint">geen poort</span>'}</span></div>`).join('') : emptyState('box', 'Geen containers', '', '', true);
  }
  async function loadDomains(fresh) {
    const el = $('[data-dom]', body);
    let d; try { d = await api('GET', `/api/network/domains${fresh ? '?fresh=1' : ''}`); } catch (e) { el.innerHTML = errorBox('Domeinen niet gecontroleerd', e.message); return; }
    if (!alive) return;
    const ports = d.ports || {};
    const portWarn = ports.p80 === false || ports.p443 === false;
    el.innerHTML = `${portWarn ? `<div class="note b" style="margin-bottom:10px">${icon('alert')}<span><b>Poort ${[ports.p80 === false && '80', ports.p443 === false && '443'].filter(Boolean).join(' en ')} is van buitenaf niet bereikbaar.</b> Stuur in je modem poort 80 en 443 door naar je server (${esc(st ? st.lanIp : 'het IP van je server')}). Zonder poort 80 kan Caddy geen certificaat halen. (Sommige modems testen dit niet goed van binnenuit; werkt je site buitenshuis, dan is alles in orde.)</span></div>` : d.ports && ports.p80 != null ? `<p class="small muted" style="margin:-4px 0 8px">${dot('ok')} Poort 80 en 443 zijn bereikbaar via je publiek IP ${esc(d.publicIp || '')}.</p>` : ''}
      ${d.domains.length ? d.domains.map((x) => { const okAll = x.pointsHere && x.tls.ok && x.tls.days > 14; const s = !x.pointsHere || !x.tls.ok ? 'bad' : x.tls.days <= 14 ? 'warn' : 'ok';
        return `<div class="nrow"><span class="nw-ic" style="${s === 'ok' ? 'background:var(--okS);color:var(--ok)' : s === 'warn' ? 'background:var(--warnS);color:var(--warnT)' : 'background:var(--badS);color:var(--bad)'}">${icon(okAll ? 'lock' : 'alert', 'sm')}</span>
          <span class="grow"><b><a href="https://${esc(x.domain)}" target="_blank" rel="noopener" style="color:inherit">${esc(x.domain)}</a>${x.site ? ` <span class="tag n">${esc(x.site)}</span>` : ''}</b>
          <small>${x.dnsErr ? `DNS: ${esc(x.dnsErr)}` : x.pointsHere ? `wijst naar je IP (${esc(x.ips.join(', '))})` : `wijst naar ${esc(x.ips.join(', ') || '?')}, niet naar je IP ${esc(d.publicIp || '')} – kijk je DuckDNS-updater na`}</small></span>
          <span class="end"><span class="pill ${x.tls.ok ? (x.tls.days <= 14 ? 'warn' : 'ok') : 'bad'}" title="${esc(x.tls.issuer || x.tls.why || '')}">${x.tls.ok ? `https · nog ${x.tls.days} d` : `https: ${esc(x.tls.why || 'fout')}`}</span></span></div>`; }).join('')
        : emptyState('globe', 'Nog geen domeinen', 'Geef een site een domein (bv. naam.duckdns.org) bij Websites.', '', true)}
      <p class="tiny faint" style="margin-top:8px">Laatst nagekeken ${esc(ago(d.at))}</p>`;
  }

  // ---------------------------------------------------------------- live verkeer
  let raf = 0;
  const draw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
    const box = $('[data-chart]', body); if (!box || !alive) return;
    line(box, { t: hist.t, series: [{ name: 'Download', values: hist.rx, color: 'var(--c-down)' }, { name: 'Upload', values: hist.tx, color: 'var(--c-up)' }], fmt: (v, tick) => (tick ? nl(v / 1e6, v === 0 ? 0 : v < 1e6 ? 2 : v < 1e7 ? 1 : 0) : mbs(v)), label: 'Netwerkverkeer', seconds: true, height: 150, keepHoverT: box._hoverT });
    const now = $('[data-now]', body); const r = hist.rx[hist.rx.length - 1], t = hist.tx[hist.tx.length - 1];
    if (now && r != null) now.innerHTML = `<span style="color:var(--c-down)">↓</span> ${mbs(r)} <span class="sep">·</span> <span style="color:var(--c-up)">↑</span> ${mbs(t || 0)}`;
  }); };
  (async () => {
    try { const s = await api('GET', '/api/stats?range=5m'); hist.t = s.history.t.slice(); hist.rx = s.history.rx.slice(); hist.tx = s.history.tx.slice(); draw(); } catch { /* */ }
    unsubs.push(Live.on('stats', (d) => { if (!d.now || !d.now.t) return; if (hist.t.length && d.now.t <= hist.t[hist.t.length - 1]) return; hist.t.push(d.now.t); hist.rx.push(d.now.rx); hist.tx.push(d.now.tx); const cut = d.now.t - 5 * 60e3; while (hist.t.length && hist.t[0] < cut) { hist.t.shift(); hist.rx.shift(); hist.tx.shift(); } if (!document.hidden) draw(); }));
  })();

  // ---------------------------------------------------------------- toestellen
  async function loadDevs(refresh) {
    try { devs = await api(refresh ? 'POST' : 'GET', refresh ? '/api/network/devices/refresh' : '/api/network/devices'); } catch (e) { $('[data-devs]', body).innerHTML = errorBox('Toestellen niet gevonden', e.message); return; }
    if (alive) drawDevs();
  }
  function drawDevs() {
    let list = devs.devices.filter((d) => !q || `${d.name} ${d.host} ${d.vendor} ${d.ip} ${d.mac}`.toLowerCase().includes(q));
    const ipn = (ip) => ip.split('.').reduce((a, x) => a * 256 + Number(x), 0);
    list = list.slice().sort(sort === 'ip' ? (a, b) => ipn(a.ip) - ipn(b.ip) : sort === 'nieuw' ? (a, b) => (b.firstSeen || 0) - (a.firstSeen || 0) : (a, b) => (b.self - a.self) || (a.unknown - b.unknown) || a.name.localeCompare(b.name, 'nl'));
    $('[data-count]', body).textContent = `· ${devs.devices.length}`;
    $('[data-devs]', body).innerHTML = list.map((d) => `<div class="nrow ${d.unknown ? 'unk' : ''}"><span class="nw-ic t-${d.type}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${TYPE_ICON[d.type] || TYPE_ICON.unknown}"/></svg></span>
        <span class="grow"><b>${esc(d.name)}${d.isNew ? ' <span class="nw-new">NIEUW</span>' : ''}</b><small>${esc([d.ip, d.vendor, TYPE_NAME[d.type]].filter(Boolean).join(' · '))}${d.state === 'ok' ? '' : ' · even weg'}</small></span>
        <span class="end"><button class="btn sm ${d.unknown ? 'pri' : 'ghost icon'}" data-name="${esc(d.mac)}" aria-label="Naam geven">${d.unknown ? 'Naam geven' : icon('edit', 'sm')}</button></span></div>`).join('') || '<p class="muted small" style="padding:12px">Niets gevonden.</p>';
  }
  body.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-sort]');
    if (s) { sort = s.dataset.sort; $$('[data-sort]', body).forEach((b) => b.classList.toggle('on', b === s)); drawDevs(); return; }
    const n = e.target.closest('[data-name]');
    if (n) {
      const d = devs.devices.find((x) => x.mac === n.dataset.name);
      const v = await prompt('Wie is dit?', { value: d.givenName || (d.unknown ? '' : d.name), label: [d.vendor, d.host, d.ip, d.mac.toUpperCase()].filter(Boolean).join(' · '), placeholder: 'bv. Laptop van Noor', ok: 'Bewaren' });
      if (v === null) return;
      try { await api('POST', '/api/devices/name', { mac: d.mac, name: v }); toast(v ? 'Naam bewaard' : 'Naam gewist'); loadDevs(); } catch (x) { fail(x); }
      return;
    }
    if (e.target.closest('[data-refresh]')) { toast('Namen worden opnieuw gezocht…'); await loadDevs(true); setTimeout(() => loadDevs(), 6000); return; }
    if (e.target.closest('[data-recheck]')) { const b = e.target.closest('[data-recheck]'); b.disabled = true; $('[data-dom]', body).innerHTML = skel(3); await loadDomains(true); b.disabled = false; return; }
    const sp = e.target.closest('[data-speedrun]');
    if (sp) { sp.disabled = true; sp.innerHTML = '<span class="spinner"></span>Meten… (± 30 s)'; try { await api('POST', '/api/server/speedtest'); } catch (x) { fail(x); } loadStatus(); }
  });
  $('[data-q]', body).addEventListener('input', debounce((e) => { q = e.target.value.toLowerCase(); drawDevs(); }, 100));

  loadStatus(); loadDomains(); loadDevs();
  setTimeout(() => { if (alive) loadDevs(); }, 5000);
  timers.push(setInterval(() => { if (!document.hidden) loadStatus(); }, 30000));
  timers.push(setInterval(() => { if (!document.hidden) loadDevs(); }, 60000));
  unsubs.push(Live.on('speedtest', debounce(() => loadStatus(), 300)));
  const onResize = debounce(draw, 150); addEventListener('resize', onResize);
  return () => { alive = false; unsubs.forEach((u) => u()); timers.forEach(clearInterval); cancelAnimationFrame(raf); removeEventListener('resize', onResize); };
}
