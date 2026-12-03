'use strict';
/*
 * Netwerk: hoe je server met internet verbonden is (kabelsnelheid, fouten, DNS) en wie er op je netwerk zit,
 * met een echte naam per apparaat in plaats van enkel een adres.
 *
 * Namen zoeken we op vier manieren, de beste wint:
 *   1. de naam die jij zelf gaf
 *   2. de naam die het toestel zelf doorgeeft (mDNS: iPhones, Macs, Android, Linux, printers, tv's)
 *   3. de Windows-naam (NetBIOS) of de naam die je router kent (omgekeerde DNS)
 *   4. het merk, uit het begin van het MAC-adres (officiële IEEE-lijst, één keer gedownload)
 */
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const dns = require('dns').promises;

module.exports = function network(ctx) {
  const { CFG, DEMO, store, wrap } = ctx;
  const HR = process.env.HOST_ROOT && fs.existsSync(path.join(process.env.HOST_ROOT, 'proc')) ? process.env.HOST_ROOT : '';
  const read = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };

  // ------------------------------------------------------------ verbinding van de server zelf
  function links() {
    if (DEMO) return [{ name: 'eno1', kind: 'kabel', up: true, speed: 1000, duplex: 'full', mtu: 1500, rxErrors: 0, txErrors: 0, drops: 3, mac: 'd8:9e:f3:12:4a:01' }];
    const base = path.join(HR || '/', 'sys/class/net');
    let names = []; try { names = fs.readdirSync(base); } catch { return []; }
    return names.filter((n) => n !== 'lo' && !/^(docker|br-|veth|virbr|tailscale|tun|wg)/.test(n)).map((n) => {
      const d = path.join(base, n); const stat = (k) => Number(read(path.join(d, 'statistics', k))) || 0;
      const speed = Number(read(path.join(d, 'speed')));
      return { name: n, kind: fs.existsSync(path.join(d, 'wireless')) ? 'wifi' : 'kabel', up: read(path.join(d, 'operstate')) === 'up', speed: speed > 0 ? speed : null,
        duplex: read(path.join(d, 'duplex')) || null, mtu: Number(read(path.join(d, 'mtu'))) || null, mac: read(path.join(d, 'address')),
        rxErrors: stat('rx_errors'), txErrors: stat('tx_errors'), drops: stat('rx_dropped') + stat('tx_dropped') };
    }).sort((a, b) => b.up - a.up || (b.speed || 0) - (a.speed || 0));
  }
  // hoe snel sites opgezocht worden (eerst rechtstreeks bij de DNS-server, anders via het besturingssysteem)
  async function dnsMs() {
    for (const ask of [() => dns.resolve4('cloudflare.com'), () => dns.lookup('cloudflare.com')]) {
      const t = performance.now();
      try { await ask(); return Math.round(performance.now() - t); } catch { /* volgende manier proberen */ }
    }
    return null;
  }

  // ------------------------------------------------------------ merk uit het MAC-adres (IEEE-lijst)
  const OUI_FILE = path.join(CFG.dataDir, 'oui.txt');
  let oui = null, ouiLoading = null;
  const shortVendor = (v) => v.replace(/,?\s*(inc|ltd|llc|co|corp|corporation|limited|gmbh|s\.?a|b\.?v|technologies|technology|electronics|communications?|international|holdings?|group)\.?\b/gi, '').replace(/\(.*?\)/g, '').replace(/[,.\s]+$/, '').replace(/\s{2,}/g, ' ').trim();
  function parseOui(txt) { const m = new Map(); for (const l of txt.split('\n')) { const r = l.match(/^([0-9A-F]{2})-([0-9A-F]{2})-([0-9A-F]{2})\s+\(hex\)\s+(.+)$/); if (r) m.set(`${r[1]}${r[2]}${r[3]}`.toLowerCase(), shortVendor(r[4].trim())); } return m; }
  function loadOui() {
    if (oui || ouiLoading) return;
    ouiLoading = (async () => {
      try {
        const st = fs.statSync(OUI_FILE, { throwIfNoEntry: false });
        if (!st || Date.now() - st.mtimeMs > 60 * 864e5) {
          const r = await fetch('https://standards-oui.ieee.org/oui/oui.txt', { signal: AbortSignal.timeout(60000) });
          if (r.ok) fs.writeFileSync(OUI_FILE, await r.text());
        }
        oui = parseOui(read(OUI_FILE));
      } catch { oui = oui || new Map(); } finally { ouiLoading = null; }
    })();
  }
  const randomMac = (mac) => /^.[26ae]/i.test(mac);
  const vendorOf = (mac) => (oui && !randomMac(mac) ? oui.get(mac.replace(/:/g, '').slice(0, 6).toLowerCase()) || '' : '');

  // ------------------------------------------------------------ naam die het toestel zelf doorgeeft
  function readName(buf, off) {
    const labels = []; let jumped = false, end = off, guard = 0;
    while (off < buf.length && guard++ < 64) {
      const len = buf[off];
      if (len === 0) { if (!jumped) end = off + 1; break; }
      if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
      labels.push(buf.slice(off + 1, off + 1 + len).toString('utf8')); off += 1 + len;
    }
    return { name: labels.join('.'), end };
  }
  function udpQuery(ip, port, packet, parse, timeout = 700) {
    return new Promise((resolve) => {
      const s = dgram.createSocket('udp4'); let done = false;
      const fin = (v) => { if (done) return; done = true; clearTimeout(t); try { s.close(); } catch { /* */ } resolve(v); };
      const t = setTimeout(() => fin(''), timeout);
      s.on('error', () => fin(''));
      s.on('message', (msg) => { try { fin(parse(msg) || ''); } catch { fin(''); } });
      s.send(packet, port, ip, (e) => { if (e) fin(''); });
    });
  }
  // mDNS: "wie ben jij?" rechtstreeks aan het toestel vragen (PTR van zijn adres)
  function mdnsName(ip) {
    const q = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
      ...[...ip.split('.').reverse(), 'in-addr', 'arpa'].map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0, 0, 12, 0x80, 1])]);
    return udpQuery(ip, 5353, q, (m) => {
      const an = m.readUInt16BE(6); if (!an) return '';
      let off = 12; const qd = m.readUInt16BE(4);
      for (let i = 0; i < qd; i++) off = readName(m, off).end + 4;
      for (let i = 0; i < an; i++) { const r = readName(m, off); off = r.end; const type = m.readUInt16BE(off); const rdl = m.readUInt16BE(off + 8); if (type === 12) return readName(m, off + 10).name.replace(/\.local\.?$/, ''); off += 10 + rdl; }
      return '';
    });
  }
  // NetBIOS: de naam van Windows-pc's
  function netbiosName(ip) {
    const enc = Buffer.alloc(32); const raw = Buffer.alloc(16, 0); raw[0] = 0x2a;
    for (let i = 0; i < 16; i++) { enc[i * 2] = 0x41 + (raw[i] >> 4); enc[i * 2 + 1] = 0x41 + (raw[i] & 0xf); }
    const q = Buffer.concat([Buffer.from([0x13, 0x37, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0x20]), enc, Buffer.from([0, 0, 0x21, 0, 1])]);
    return udpQuery(ip, 137, q, (m) => {
      const n = m[56]; for (let i = 0; i < n; i++) { const o = 57 + i * 18; const name = m.slice(o, o + 15).toString('latin1').trim(); const suffix = m[o + 15]; const group = m[o + 16] & 0x80; if (suffix === 0 && !group && name) return name; }
      return '';
    });
  }
  async function reverseDns(ip) { try { const n = await Promise.race([dns.reverse(ip), new Promise((_, rj) => setTimeout(() => rj(new Error('t')), 600))]); return (n[0] || '').replace(/\.(lan|home|local|localdomain|fritz\.box|telenet\.be|proximus\.be)$/i, ''); } catch { return ''; } }

  // ------------------------------------------------------------ soort toestel raden
  const TYPES = [
    ['phone', /iphone|android|galaxy|pixel|oneplus|redmi|xiaomi.*phone|huawei|oppo|motorola|nokia/i], ['tablet', /ipad|tab|tablet|kindle/i],
    ['laptop', /macbook|laptop|notebook|thinkpad|ideapad|xps|zenbook|surface/i], ['tv', /tv|bravia|chromecast|roku|fire.?stick|apple-?tv|webos|tizen|android-?tv/i],
    ['game', /playstation|ps[45]|xbox|nintendo|switch/i], ['speaker', /sonos|nest|echo|alexa|homepod|google-?home|speaker/i],
    ['printer', /printer|epson|canon|brother|hp-?(laser|desk|office)|officejet|laserjet/i], ['router', /router|fritz|modem|gateway|tp-?link|netgear|ubiquiti|unifi|mikrotik|technicolor|sagemcom|zyxel/i],
    ['iot', /espressif|esp32|esp8266|shelly|tasmota|tuya|sonoff|philips.?hue|hue-?bridge|ring|raspberry/i], ['pc', /desktop|pc|windows|workstation|asus|msi|gigabyte|dell|lenovo|acer|intel/i],
  ];
  const guessType = (s) => (TYPES.find(([, re]) => re.test(s)) || ['unknown'])[0];
  const pretty = (h) => h.replace(/\.(local|lan)$/i, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());

  // ------------------------------------------------------------ alles samen
  const names = () => store.read('net-names', {}); // mac → { host, src, at }
  let busy = false;
  async function lookup(list) {
    if (busy) return; busy = true;
    try {
      const cache = names(); const now = Date.now(); let changed = false;
      for (const d of list) {
        const c = cache[d.mac];
        if (c && now - c.at < 6 * 3600e3) continue;
        let host = '', src = '';
        const m = await mdnsName(d.ip); if (m) { host = m; src = 'toestel'; }
        if (!host) { const n = await netbiosName(d.ip); if (n) { host = n; src = 'windows'; } }
        if (!host) { const r = await reverseDns(d.ip); if (r && !/^\d+[-.]\d+/.test(r)) { host = r; src = 'router'; } }
        cache[d.mac] = { host, src, at: now }; changed = true;
      }
      if (changed) store.write('net-names', cache);
    } finally { busy = false; }
  }
  const DEMO_NAMES = { 'a4:91:b1:00:12:01': ['Router', 'router', 'Technicolor'], 'd8:9e:f3:12:4a:01': ['jouwserver', 'toestel', 'Intel'], '5e:31:aa:09:7c:42': ['iPhone van Sam', 'toestel', ''], 'a4:83:e7:0b:22:5d': ['Laptop van Noor', 'windows', 'Lenovo'], '78:bd:bc:3f:10:e2': ['Samsung TV woonkamer', 'toestel', 'Samsung'], 'f0:18:98:5c:cc:03': ['', '', 'Xiaomi'], '2c:f0:5d:a1:77:9c': ['GAMING-PC', 'windows', 'ASUSTek'] };
  async function devices() {
    loadOui();
    const base = await ctx.hosttools.devices();
    if (!DEMO) lookup(base.devices).catch(() => {});
    const cache = names(); const own = store.read('devices', { names: {} }).names || {};
    const out = base.devices.map((d) => {
      const dn = DEMO ? DEMO_NAMES[d.mac] || ['', '', ''] : null;
      const found = DEMO ? (dn[0] ? { host: dn[0], src: dn[1] } : null) : cache[d.mac];
      const vendor = DEMO ? dn[2] : vendorOf(d.mac);
      const host = found && found.host ? pretty(found.host) : '';
      const name = own[d.mac] || host || (d.self ? 'Deze server' : vendor ? `${vendor}-toestel` : 'Onbekend apparaat');
      const type = d.self ? 'server' : guessType(`${own[d.mac] || ''} ${host} ${vendor}`);
      return { ...d, name, givenName: own[d.mac] || '', host, nameFrom: own[d.mac] ? 'jij' : found && found.host ? found.src : '', vendor, type, randomMac: randomMac(d.mac), unknown: !own[d.mac] && !host };
    });
    return { lan: base.lan, devices: out, wol: base.wol, notifyNew: base.notifyNew, ouiReady: DEMO || !!(oui && oui.size) };
  }
  async function overview() {
    // speed: laatste geslaagde meting (bits/s); speedError: als de laatste poging mislukte; plan: je abonnement (Mbit/s)
    const st = ctx.servertools.speedState();
    return { links: links(), dnsMs: await dnsMs(), speed: st.last, speedError: st.error, speedBusy: st.busy, plan: st.plan, nextAuto: st.nextAuto, history: st.history.slice(-20) };
  }

  // ------------------------------------------------------------ verbinding: kaart, gateway (modem), DNS
  const hex2ip = (h) => [h.slice(6, 8), h.slice(4, 6), h.slice(2, 4), h.slice(0, 2)].map((x) => parseInt(x, 16)).join('.');
  function route() {
    if (DEMO) return { iface: 'enp1s0', gateway: '192.168.50.1' };
    const txt = read(path.join(HR || '/', 'proc/1/net/route')) || read('/proc/net/route');
    for (const l of txt.split('\n').slice(1)) { const p = l.trim().split(/\s+/); if (p[1] === '00000000' && p[2] && p[2] !== '00000000') return { iface: p[0], gateway: hex2ip(p[2]) }; }
    return { iface: '', gateway: '' };
  }
  // Het echte IP van de server op je thuisnetwerk, uit de tabellen van de server zelf (/proc/1/net/fib_trie).
  // HOST_LAN_IP in .env is maar een momentopname van bij de installatie: geeft de modem je server later een ander
  // adres, dan wezen links (zoals OpenSpeedTest) naar een adres waar niets meer antwoordt.
  function realLanIp() {
    if (DEMO) return '';
    const txt = read(path.join(HR || '/', 'proc/1/net/fib_trie')); if (!txt) return '';
    const local = []; const lines = txt.split('\n');
    for (let i = 1; i < lines.length; i++) if (/\/32 host LOCAL/.test(lines[i])) { const m = lines[i - 1].match(/(\d+\.\d+\.\d+\.\d+)/); if (m) local.push(m[1]); }
    // geen loopback, Docker-netwerken (172.16–31), Tailscale (100.64/10) of link-local
    const ok = [...new Set(local)].filter((ip) => !/^(127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip));
    const gw = route().gateway; const net3 = gw.split('.').slice(0, 3).join('.');
    return ok.find((ip) => gw && ip.startsWith(`${net3}.`)) || ok.find((ip) => /^(192\.168\.|10\.)/.test(ip)) || ok[0] || '';
  }
  const envLanIp = CFG.hostLanIp;
  function refreshLanIp() {
    try {
      const ip = realLanIp();
      if (ip && ip !== CFG.hostLanIp) { console.log(`Netwerk: IP van de server is ${ip}${envLanIp && envLanIp !== ip ? ` (in .env staat nog ${envLanIp})` : ''}`); CFG.hostLanIp = ip; } // geheim-ok
    } catch { /* volgende keer */ }
  }
  refreshLanIp(); setInterval(refreshLanIp, 10 * 60e3).unref();

  function dnsServers() {
    if (DEMO) return ['192.168.50.1', '1.1.1.1'];
    for (const f of ['run/systemd/resolve/resolv.conf', 'etc/resolv.conf']) {
      const t = read(path.join(HR || '/', f)); const l = [...t.matchAll(/^nameserver\s+(\S+)/gm)].map((m) => m[1]).filter((x) => !/^127\./.test(x));
      if (l.length) return l;
    }
    return [];
  }
  function connection() {
    const r = route(); const all = links();
    const l = all.find((x) => x.name === r.iface) || all[0] || null;
    let driver = '';
    if (l && !DEMO) { try { driver = path.basename(fs.readlinkSync(path.join(HR || '/', 'sys/class/net', l.name, 'device/driver'))); } catch { /* */ } }
    if (DEMO && l) { l.name = 'enp1s0'; driver = 'r8169'; }
    return { iface: l ? { ...l, driver } : null, gateway: r.gateway, dns: dnsServers(), lanIp: CFG.hostLanIp || '' };
  }

  // ------------------------------------------------------------ ping (modem en internet) met pakketverlies
  const { spawn } = require('child_process');
  const net = require('net');
  function icmpPing(host, count = 5) {
    return new Promise((resolve) => {
      let out = ''; let p;
      try { p = spawn('ping', ['-c', String(count), '-i', '0.2', '-W', '1', '-q', host]); } catch { return resolve(null); }
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
      p.on('error', () => resolve(null));
      p.on('close', () => {
        const m = out.match(/(\d+) packets transmitted, (\d+) (?:packets )?received/); if (!m) return resolve(null);
        const rtt = out.match(/= [\d.]+\/([\d.]+)\/([\d.]+)/);
        resolve({ sent: Number(m[1]), got: Number(m[2]), loss: Math.round((1 - Number(m[2]) / Number(m[1])) * 100), avg: rtt ? Math.round(Number(rtt[1]) * 10) / 10 : null, max: rtt ? Math.round(Number(rtt[2]) * 10) / 10 : null, how: 'ping' });
      });
    });
  }
  // lukt ping niet in de container: dan meten hoe snel een verbinding opgezet wordt (TCP)
  async function tcpPing(host, ports, count = 5) {
    const times = []; let fails = 0;
    for (let i = 0; i < count; i++) {
      let ok = false;
      for (const port of ports) {
        const t = await new Promise((resolve) => { const t0 = performance.now(); const s = net.connect({ host, port, timeout: 1500 }); s.on('connect', () => { s.destroy(); resolve(performance.now() - t0); }); s.on('error', (e) => { s.destroy(); resolve(e.code === 'ECONNREFUSED' ? performance.now() - t0 : null); }); s.on('timeout', () => { s.destroy(); resolve(null); }); });
        if (t != null) { times.push(t); ok = true; break; }
      }
      if (!ok) fails++;
    }
    return { sent: count, got: count - fails, loss: Math.round((fails / count) * 100), avg: times.length ? Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 10) / 10 : null, max: times.length ? Math.round(Math.max(...times) * 10) / 10 : null, how: 'tcp' };
  }
  let pingCache = { t: 0, v: null, busy: null };
  async function pings() {
    if (DEMO) { const j = () => Math.random(); return { gateway: { host: '192.168.50.1', avg: 0.6 + j() * 0.4, max: 1.8, loss: 0, how: 'ping' }, internet: { host: '1.1.1.1', avg: 11 + j() * 4, max: 19, loss: 0, how: 'ping' }, at: Date.now() }; }
    if (pingCache.v && Date.now() - pingCache.t < 30000) return pingCache.v;
    if (pingCache.busy) return pingCache.busy;
    pingCache.busy = (async () => {
      const gw = route().gateway;
      const one = async (host, ports) => { if (!host) return null; const r = (await icmpPing(host)) || (await tcpPing(host, ports)); return { host, ...r }; };
      const [g, i] = await Promise.all([one(gw, [80, 443, 53]), one('1.1.1.1', [443, 53])]);
      pingCache = { t: Date.now(), v: { gateway: g, internet: i, at: Date.now() }, busy: null };
      return pingCache.v;
    })();
    return pingCache.busy;
  }

  // ------------------------------------------------------------ verkeer: vandaag en deze maand
  const usage = () => store.read('net-usage', { days: {} });
  let lastCnt = null, dirty = 0;
  const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  function countTraffic() {
    if (DEMO) return;
    const iface = route().iface;
    const txt = (HR && read(path.join(HR, 'proc/1/net/dev'))) || read('/proc/net/dev');
    let rx = 0, tx = 0, found = false;
    for (const l of txt.split('\n').slice(2)) { const m = l.match(/^\s*([^:]+):\s*(.*)/); if (!m) continue; const n = m[1].trim(); if (iface ? n !== iface : /^(lo|veth|docker|br-|virbr|tailscale)/.test(n)) continue; const v = m[2].trim().split(/\s+/).map(Number); rx += v[0]; tx += v[8]; found = true; }
    if (!found) return;
    if (lastCnt && rx >= lastCnt.rx && tx >= lastCnt.tx) {
      const u = usage(); const k = dayKey(); const e = u.days[k] || (u.days[k] = [0, 0]);
      e[0] += rx - lastCnt.rx; e[1] += tx - lastCnt.tx;
      const keys = Object.keys(u.days).sort(); if (keys.length > 400) for (const old of keys.slice(0, keys.length - 400)) delete u.days[old];
      if (++dirty >= 4) { store.write('net-usage', u); dirty = 0; }
    }
    lastCnt = { rx, tx };
  }
  setInterval(countTraffic, 30000).unref(); setTimeout(countTraffic, 3000).unref();
  function traffic() {
    if (DEMO) { const h = new Date().getHours() + new Date().getMinutes() / 60; return { today: { rx: 2.1e9 * (h / 24) + 3.4e8, tx: 0.42e9 * (h / 24) + 6e7 }, month: { rx: 61.8e9, tx: 11.3e9 }, since: Date.now() - 40 * 864e5 }; }
    const u = usage(); const k = dayKey(); const mk2 = k.slice(0, 7);
    const t = u.days[k] || [0, 0]; let mr = 0, mt = 0;
    for (const [d, v] of Object.entries(u.days)) if (d.startsWith(mk2)) { mr += v[0]; mt += v[1]; }
    const first = Object.keys(u.days).sort()[0];
    return { today: { rx: t[0], tx: t[1] }, month: { rx: mr, tx: mt }, since: first ? new Date(`${first}T00:00:00`).getTime() : Date.now() };
  }

  // ------------------------------------------------------------ domeinen: wijst DuckDNS naar je publiek IP, is https geldig?
  const tls = require('tls');
  function tlsInfo(domain) {
    return new Promise((resolve) => {
      const host = CFG.caddyContainer ? CFG.upstreamHost : domain;
      const s = tls.connect({ host, port: 443, servername: domain, rejectUnauthorized: false, timeout: 5000 }, () => {
        const c = s.getPeerCertificate(); s.end();
        if (!c || !c.valid_to) return resolve({ ok: false, why: 'geen certificaat' });
        const match = !!(c.subjectaltname && c.subjectaltname.split(/,\s*/).some((x) => x === `DNS:${domain}` || (x.startsWith('DNS:*.') && domain.endsWith(x.slice(5)))));
        const days = Math.round((new Date(c.valid_to) - Date.now()) / 864e5);
        resolve({ ok: match && days >= 0, days, issuer: (c.issuer && (c.issuer.O || c.issuer.CN)) || '', why: !match ? 'certificaat hoort bij een ander domein' : days < 0 ? 'verlopen' : '' });
      });
      s.on('error', (e) => resolve({ ok: false, why: e.code === 'ECONNREFUSED' ? 'https antwoordt niet (Caddy?)' : e.message }));
      s.on('timeout', () => { s.destroy(); resolve({ ok: false, why: 'time-out' }); });
    });
  }
  const portOpen = (host, port) => new Promise((resolve) => { const s = net.connect({ host, port, timeout: 3000 }); s.on('connect', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); }); });
  let domCache = { t: 0, v: null, busy: null };
  async function domainChecks(force) {
    if (!force && domCache.v && Date.now() - domCache.t < 10 * 60e3) return domCache.v;
    if (domCache.busy) return domCache.busy;
    domCache.busy = (async () => {
      const pub = await ctx.publicIp().catch(() => '');
      const sites = ctx.sites();
      const list = [...new Set([CFG.panelDomain, ...sites.map((s) => s.domain), ...ctx.caddyDomains()].filter(Boolean))];
      let out;
      if (DEMO) {
        out = list.map((d, i) => ({ domain: d, site: (sites.find((s) => s.domain === d) || {}).name || (d === CFG.panelDomain ? 'paneel' : ''), ips: [pub], pointsHere: true, tls: { ok: true, days: 61 - i * 7, issuer: "Let's Encrypt" } }));
      } else {
        out = await Promise.all(list.map(async (d) => {
          let ips = []; let dnsErr = '';
          try { ips = await dns.resolve4(d); } catch (e) { dnsErr = e.code === 'ENOTFOUND' ? 'bestaat niet (maak de naam aan op duckdns.org)' : e.code || e.message; }
          return { domain: d, site: (sites.find((s) => s.domain === d) || {}).name || (d === CFG.panelDomain ? 'paneel' : ''), ips, dnsErr, pointsHere: !!pub && ips.includes(pub), tls: await tlsInfo(d) };
        }));
      }
      // poort 80/443 via je publiek IP (dat gaat via je modem: werkt het, dan staan de poorten open)
      let ports = { p80: null, p443: null };
      if (DEMO) ports = { p80: true, p443: true };
      else if (pub) { const [a, b] = await Promise.all([portOpen(pub, 80), portOpen(pub, 443)]); ports = { p80: a, p443: b }; }
      domCache = { t: Date.now(), v: { publicIp: pub, domains: out, ports, at: Date.now() }, busy: null };
      return domCache.v;
    })().catch((e) => { domCache.busy = null; throw e; });
    return domCache.busy;
  }

  // ------------------------------------------------------------ diensten en poorten (welke container gebruikt welke poort)
  async function services() {
    let rows;
    if (DEMO) rows = [['caddy', 'caddy:2', '0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp'], ['serverpaneel', 'serverpaneel:latest', '0.0.0.0:3000->3000/tcp'], ['openspeedtest', 'openspeedtest/latest', '0.0.0.0:3010->3000/tcp'], ['nextcloud', 'nextcloud:29', '0.0.0.0:8081->80/tcp'], ['vakantie-planner', 'vakantie-planner', '0.0.0.0:8080->3000/tcp'], ['serverpaneel-printer', 'serverpaneel-printer', ''], ['duckdns', 'linuxserver/duckdns', '']];
    else { const r = await ctx.run('docker', ['ps', '--format', '{{.Names}}|{{.Image}}|{{.Ports}}'], { quiet: true }); rows = r.out.split('\n').map((l) => l.split('|')).filter((x) => x[0]); }
    const out = rows.map(([name, image, ports]) => {
      const list = []; const seen = new Set();
      for (const m of String(ports || '').matchAll(/(?:([\d.:[\]]+):)?(\d+)->(\d+)\/(tcp|udp)/g)) { const k = `${m[2]}/${m[4]}`; if (seen.has(k)) continue; seen.add(k); list.push({ host: Number(m[2]), container: Number(m[3]), proto: m[4] }); }
      return { name, image, ports: list };
    }).sort((a, b) => (b.ports.length > 0) - (a.ports.length > 0) || ((a.ports[0] || {}).host || 1e6) - ((b.ports[0] || {}).host || 1e6));
    // OpenSpeedTest: enkel een link geven als de container echt draait (anders opent er niets)
    const st = out.find((s) => /openspeedtest/i.test(`${s.name} ${s.image}`) && s.ports.length);
    const site = ctx.sites().find((s) => s.appId === 'openspeedtest');
    const port = st ? st.ports[0].host : site && site.port ? Number(site.port) : null;
    const domain = site && site.domain ? site.domain : '';
    const url = !st ? '' : domain ? `https://${domain}` : CFG.hostLanIp && port ? `http://${CFG.hostLanIp}:${port}` : '';
    return { list: out, speedtest: { found: !!st, installed: !!(st || site), port, domain, url, site: site ? site.name : '' } };
  }

  async function status() {
    const [p, svc] = await Promise.all([pings(), services()]);
    return { ...connection(), pings: p, traffic: traffic(), services: svc, publicIp: await ctx.publicIp().catch(() => ''), at: Date.now() };
  }

  function routes(app) {
    app.get('/api/network', wrap(async (req, res) => res.json(await overview())));
    app.get('/api/network/status', wrap(async (req, res) => res.json(await status())));
    app.get('/api/network/domains', wrap(async (req, res) => res.json(await domainChecks(req.query.fresh === '1'))));
    app.get('/api/network/devices', wrap(async (req, res) => res.json(await devices())));
    app.post('/api/network/devices/refresh', wrap(async (req, res) => { store.write('net-names', {}); res.json(await devices()); }));
  }
  return { routes, links, devices };
};
