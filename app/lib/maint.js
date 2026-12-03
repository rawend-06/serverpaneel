'use strict';
/*
 * Onderhoud van de server:
 *  - gezondheidscheck: schijfruimte, temperatuur, systeemupdates, Docker, containers die blijven herstarten,
 *    https-certificaten (Caddy) en de printer – groen/oranje/rood, met wanneer laatst gecontroleerd
 *  - systeemupdates: aantal, lijst, installeren met live uitvoer
 *  - opruimen: eerst tonen hoeveel elke actie vrijmaakt, dan kiezen wat weg mag
 *  - logs bekijken
 * Root-acties gebeuren op de server zelf via een kort hulpje (zelfde image + nsenter), zoals bij de terminal.
 * Updates installeren loopt op de server zelf verder (los van Docker): ook als Docker mee bijgewerkt wordt.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const tls = require('tls');
const { spawn } = require('child_process');

module.exports = function maint(ctx) {
  const { CFG, DEMO, store, wrap, bad, run, metrics, broadcast } = ctx;
  const HR = process.env.HOST_ROOT && fs.existsSync(path.join(process.env.HOST_ROOT, 'proc')) ? process.env.HOST_ROOT : '';
  const last = () => store.read('maint-last', {});
  const setLast = (k) => store.update('maint-last', {}, (l) => { l[k] = Date.now(); });
  const parseSize = (s) => { const m = String(s || '').trim().match(/^([\d.,]+)\s*([KMGTP]?)i?B?$/i); if (!m) return 0; return Math.round(parseFloat(m[1].replace(',', '.')) * ({ '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 }[m[2].toUpperCase()] || 1)); };
  const gb = (b) => `${(b / 1e9).toFixed(b >= 1e10 ? 0 : 1).replace('.', ',')} GB`;

  // ------------------------------------------------------------ een script als root op de server (uitvoer live)
  async function hostSpawn(script, onData, { timeout = 15 * 60e3 } = {}) {
    const img = await ctx.selfImage();
    const name = `serverpaneel-onderhoud-${crypto.randomBytes(3).toString('hex')}`;
    return new Promise((resolve) => {
      let out = '';
      const p = spawn('docker', ['run', '--rm', '--name', name, '--privileged', '--pid=host', '--net=host', '--entrypoint', 'nsenter', img, '-t', '1', '-m', '-u', '-n', '-i', '--', 'sh', '-c', script]);
      const on = (d) => { const s = d.toString(); out += s; if (out.length > 4e6) out = out.slice(-2e6); if (onData) onData(s); };
      p.stdout.on('data', on); p.stderr.on('data', on);
      const t = setTimeout(() => { on('\n[duurde te lang: gestopt]\n'); run('docker', ['rm', '-f', name], { quiet: true }); }, timeout);
      p.on('error', (e) => { clearTimeout(t); resolve({ code: 127, out: String(e) }); });
      p.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
    });
  }
  const hostRun = (script, o) => hostSpawn(script, null, o);

  // ------------------------------------------------------------ taken met live uitvoer
  const jobs = new Map(); let busy = null;
  function startJob(kind, title, fn) {
    if (busy) throw bad(`Er loopt al een onderhoudstaak (${busy.title}). Wacht even.`, 409);
    const job = { id: crypto.randomBytes(6).toString('hex'), kind, title, status: 'running', log: '', started: Date.now(), result: null };
    jobs.set(job.id, job); busy = job;
    const say = (s) => { job.log += s; if (job.log.length > 2e6) job.log = job.log.slice(-1e6); };
    broadcast('maint', { job: job.id, status: 'running' });
    Promise.resolve().then(() => fn(job, say))
      .then((r) => { job.status = 'ok'; job.result = r || null; })
      .catch((e) => { job.status = 'error'; job.error = e.message; say(`\n!! ${e.message}\n`); })
      .finally(() => { job.finished = Date.now(); busy = null; broadcast('maint', { job: job.id, status: job.status }); if (jobs.size > 30) jobs.delete(jobs.keys().next().value); });
    return job;
  }
  const demoType = async (say, lines, ms = 260) => { for (const l of lines) { say(`${l}\n`); await new Promise((r) => setTimeout(r, ms)); } };

  // ------------------------------------------------------------ systeemupdates
  const DEMO_UPD = [['openssl', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true], ['libssl3t64', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true], ['curl', '8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6', true], ['linux-image-generic', '6.8.0.48.48', '6.8.0.49.49', false], ['docker-ce', '5:27.3.1-1', '5:27.4.0-1', false], ['containerd.io', '1.7.22-1', '1.7.24-1', false], ['python3.12', '3.12.3-1ubuntu0.2', '3.12.3-1ubuntu0.3', true], ['tzdata', '2024a-3ubuntu1.1', '2024b-0ubuntu0.24.04', false], ['ubuntu-advantage-tools', '34~24.04', '35~24.04', false], ['vim', '2:9.1.0016-1ubuntu7.3', '2:9.1.0016-1ubuntu7.4', true], ['systemd', '255.4-1ubuntu8.4', '255.4-1ubuntu8.5', false], ['libc6', '2.39-0ubuntu8.3', '2.39-0ubuntu8.4', true]]; // versienummers (geheim-ok)
  const updates = () => store.read('maint-updates', DEMO ? { at: Date.now() - 5 * 3600e3, list: DEMO_UPD.map(([name, from, to, security]) => ({ name, from, to, security })), rebootRequired: false } : null);
  function parseUpgradable(out) {
    const list = [];
    for (const l of out.split('\n')) {
      const m = l.match(/^([^\s/]+)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from:\s*([^\]]+)\]/);
      if (m) list.push({ name: m[1], to: m[3], from: m[4].trim(), security: /-security/.test(m[2]) });
    }
    return list;
  }
  async function checkUpdates(say = () => {}) {
    let res;
    if (DEMO) { await demoType(say, ['Pakketlijsten ophalen…', 'Get:1 http://security.ubuntu.com noble-security InRelease [126 kB]', 'Get:2 http://archive.ubuntu.com noble-updates InRelease [126 kB]', 'Lijsten gelezen.']); res = { at: Date.now(), list: DEMO_UPD.map(([name, from, to, security]) => ({ name, from, to, security })), rebootRequired: false }; }
    else {
      say('Pakketlijsten ophalen (apt-get update)…\n');
      const r = await hostSpawn('export LANG=C; apt-get update 2>&1 | tail -n 6; echo "===LIJST==="; apt list --upgradable 2>/dev/null; [ -f /var/run/reboot-required ] && echo REBOOT_REQUIRED; true', say, { timeout: 5 * 60e3 });
      if (r.code !== 0 && !/===LIJST===/.test(r.out)) throw new Error(`Updates opzoeken lukte niet: ${r.out.trim().split('\n').slice(-2).join(' ')}`);
      res = { at: Date.now(), list: parseUpgradable(r.out.split('===LIJST===')[1] || ''), rebootRequired: /REBOOT_REQUIRED/.test(r.out) };
    }
    store.write('maint-updates', res); setLast('updatesCheck');
    say(`\n${res.list.length ? `${res.list.length} update${res.list.length === 1 ? '' : 's'} beschikbaar (${res.list.filter((x) => x.security).length} voor veiligheid).` : 'Alles is up-to-date.'}\n`);
    return res;
  }
  const UPG_LOG = '/var/log/rawendpaneel-updates.log';
  async function installUpdates(job, say) {
    if (DEMO) {
      const list = (updates() || { list: [] }).list;
      await demoType(say, ['Pakketten installeren (apt-get upgrade)…', `De volgende pakketten worden bijgewerkt: ${list.map((x) => x.name).join(' ')}`, `${list.length} bijgewerkt, 0 nieuw geïnstalleerd, 0 verwijderd.`, ...list.flatMap((x) => [`Uitpakken van ${x.name} (${x.to}) over (${x.from}) …`, `${x.name} (${x.to}) wordt ingesteld …`]), 'Triggers voor man-db verwerken …', '', '== KLAAR =='], 180);
      store.write('maint-updates', { at: Date.now(), list: [], rebootRequired: true }); setLast('updatesInstall');
      return { installed: list.length, rebootRequired: true };
    }
    // op de server zelf laten lopen (nohup), zodat het verdergaat als Docker mee bijgewerkt wordt
    const script = `rm -f ${UPG_LOG}; nohup sh -c 'export DEBIAN_FRONTEND=noninteractive LANG=C; echo "== START $(date) =="; apt-get update -qq; apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold --with-new-pkgs upgrade; c=$?; apt-get -y autoremove --purge; echo "== KLAAR (code $c) =="' > ${UPG_LOG} 2>&1 < /dev/null & echo gestart`;
    const r = await hostRun(script, { timeout: 60e3 });
    if (!/gestart/.test(r.out)) throw new Error(`Updates starten lukte niet: ${r.out.trim().slice(-200)}`);
    say('Updates worden op de server geïnstalleerd. Dit kan enkele minuten duren.\n\n');
    const file = path.join(HR || '/', UPG_LOG);
    let pos = 0; const t0 = Date.now();
    while (Date.now() - t0 < 45 * 60e3) {
      await new Promise((res) => setTimeout(res, 800));
      let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch { continue; }
      if (txt.length > pos) { say(txt.slice(pos)); pos = txt.length; }
      const m = txt.match(/== KLAAR \(code (\d+)\) ==/);
      if (m) {
        setLast('updatesInstall');
        await checkUpdates(() => {}).catch(() => {});
        if (m[1] !== '0') throw new Error(`apt-get stopte met code ${m[1]}. Kijk de uitvoer hierboven na.`);
        const u = updates() || {};
        return { rebootRequired: !!u.rebootRequired };
      }
    }
    throw new Error('Het duurt langer dan 45 minuten. Kijk op de server in ' + UPG_LOG);
  }

  // ------------------------------------------------------------ opruimen
  const backupCandidates = () => {
    const out = []; const root = CFG.backupRoot; const cut = Date.now() - 30 * 864e5;
    let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
    for (const d of dirs) {
      const base = path.join(root, d.name);
      let snaps = []; try { snaps = fs.readdirSync(base, { withFileTypes: true }).filter((x) => x.isDirectory() || /\.(zip|tar|gz)$/.test(x.name)).map((x) => { const p = path.join(base, x.name); let m = 0; try { m = fs.statSync(p).mtimeMs; } catch { /* */ } return { p, m }; }).sort((a, b) => b.m - a.m); } catch { continue; }
      // altijd de 2 nieuwste per site houden; ouder dan 30 dagen mag weg (verwijderde sites: alles ouder dan 30 dagen)
      const keep = d.name === '_verwijderd' || d.name === '_databases' ? 0 : 2;
      for (const s of snaps.slice(keep)) if (s.m < cut) out.push(s.p);
    }
    return out;
  };
  async function sizeOf(paths) {
    if (!paths.length) return 0;
    if (DEMO) return paths.length * 48e6;
    let tot = 0;
    for (let i = 0; i < paths.length; i += 40) { const r = await run('du', ['-sb', ...paths.slice(i, i + 40)], { quiet: true }); for (const l of r.out.split('\n')) tot += Number((l.match(/^(\d+)/) || [])[1]) || 0; }
    return tot;
  }
  async function cleanupInfo() {
    if (DEMO) {
      return { at: Date.now(), items: [
        { id: 'images', label: 'Oude Docker-images', desc: '7 images die geen enkele container nog gebruikt', size: 3.6e9 },
        { id: 'buildcache', label: 'Docker-bouwcache', desc: 'Tussenstappen van eerder gebouwde sites', size: 0.62e9 },
        { id: 'backups', label: 'Oude backups', desc: 'Ouder dan 30 dagen (de 2 nieuwste per site blijven)', size: 0.38e9 },
        { id: 'logs', label: 'Logs', desc: 'Systeemlogboek ouder dan 7 dagen en grote containerlogs', size: 0.91e9 },
        { id: 'apt', label: 'Apt-cache', desc: 'Gedownloade installatiepakketten', size: 0.27e9 },
      ] };
    }
    const items = [];
    const df = await run('docker', ['system', 'df', '--format', '{{json .}}'], { quiet: true });
    for (const l of df.out.split('\n')) {
      let j; try { j = JSON.parse(l); } catch { continue; }
      const sz = parseSize(String(j.Reclaimable || '').split(' ')[0]);
      if (j.Type === 'Images') items.push({ id: 'images', label: 'Oude Docker-images', desc: `${Math.max(0, Number(j.TotalCount) - Number(j.Active))} images die geen enkele container nog gebruikt`, size: sz });
      if (j.Type === 'Build Cache') items.push({ id: 'buildcache', label: 'Docker-bouwcache', desc: 'Tussenstappen van eerder gebouwde sites', size: sz });
    }
    const bc = backupCandidates();
    items.push({ id: 'backups', label: 'Oude backups', desc: bc.length ? `${bc.length} backup${bc.length === 1 ? '' : 's'} ouder dan 30 dagen (de 2 nieuwste per site blijven)` : 'Niets ouder dan 30 dagen', size: await sizeOf(bc) });
    const r = await hostRun('export LANG=C; echo "journal=$(journalctl --disk-usage 2>/dev/null | grep -oE \'[0-9.]+[KMGT]?\' | tail -1)"; echo "dlogs=$(find /var/lib/docker/containers -name \'*-json.log\' -size +10M -exec du -cb {} + 2>/dev/null | tail -1 | cut -f1)"; echo "apt=$(du -sb /var/cache/apt/archives 2>/dev/null | cut -f1)"', { timeout: 60e3 });
    const kv = Object.fromEntries(r.out.split('\n').map((l) => l.trim().split('=')).filter((x) => x.length === 2));
    const journal = parseSize(kv.journal || ''); const dlogs = Number(kv.dlogs) || 0;
    // van het systeemlogboek blijft de laatste week staan: schatting van wat vrijkomt
    items.push({ id: 'logs', label: 'Logs', desc: `Systeemlogboek (${gb(journal)}) ouder dan 7 dagen${dlogs ? ` en containerlogs groter dan 10 MB (${gb(dlogs)})` : ''}`, size: Math.max(0, journal - 150e6) + dlogs });
    items.push({ id: 'apt', label: 'Apt-cache', desc: 'Gedownloade installatiepakketten', size: Number(kv.apt) || 0 });
    return { at: Date.now(), items };
  }
  async function doCleanup(ids, say) {
    let freed = 0;
    const want = new Set(ids);
    if (DEMO) {
      const info = await cleanupInfo();
      for (const it of info.items.filter((x) => want.has(x.id))) { await demoType(say, [`${it.label} opruimen…`, `  ${gb(it.size)} vrijgemaakt`], 500); freed += it.size; }
    } else {
      if (want.has('images')) { say('Oude Docker-images wissen…\n'); const r = await run('docker', ['image', 'prune', '-af'], { quiet: true }); const f = parseSize((r.out.match(/Total reclaimed space:\s*([\d.]+\s*\w+)/) || [])[1]); freed += f; say(`  ${gb(f)} vrijgemaakt\n`); }
      if (want.has('buildcache')) { say('Docker-bouwcache wissen…\n'); const r = await run('docker', ['builder', 'prune', '-af'], { quiet: true }); const f = parseSize((r.out.match(/Total(?: reclaimed space)?:\s*([\d.]+\s*\w+)/) || [])[1]); freed += f; say(`  ${gb(f)} vrijgemaakt\n`); }
      if (want.has('backups')) {
        const bc = backupCandidates(); const sz = await sizeOf(bc); say(`Oude backups wissen (${bc.length})…\n`);
        for (const p of bc) { try { fs.rmSync(p, { recursive: true, force: true }); say(`  weg: ${path.relative(CFG.backupRoot, p)}\n`); } catch (e) { say(`  lukte niet: ${p} (${e.message})\n`); } }
        freed += sz; say(`  ${gb(sz)} vrijgemaakt\n`);
      }
      if (want.has('logs') || want.has('apt')) {
        const parts = [];
        if (want.has('logs')) parts.push('echo "Systeemlogboek inkorten (ouder dan 7 dagen)…"; b=$(journalctl --disk-usage 2>/dev/null | grep -oE \'[0-9.]+[KMGT]?\' | tail -1); journalctl --vacuum-time=7d 2>&1 | tail -n 2; a=$(journalctl --disk-usage 2>/dev/null | grep -oE \'[0-9.]+[KMGT]?\' | tail -1); echo "JOURNAL $b $a"', 'echo "Grote containerlogs leegmaken…"; s=0; for f in $(find /var/lib/docker/containers -name \'*-json.log\' -size +10M 2>/dev/null); do z=$(stat -c %s "$f"); s=$((s+z)); truncate -s 0 "$f"; done; echo "DLOGS $s"');
        if (want.has('apt')) parts.push('echo "Apt-cache wissen…"; z=$(du -sb /var/cache/apt/archives 2>/dev/null | cut -f1); apt-get clean; echo "APT $z"');
        const r = await hostSpawn(`export LANG=C; ${parts.join('; ')}`, (s) => say(s.split('\n').filter((l) => !/^(JOURNAL|DLOGS|APT) /.test(l)).join('\n')), { timeout: 5 * 60e3 });
        const j = r.out.match(/JOURNAL (\S+) (\S+)/); if (j) freed += Math.max(0, parseSize(j[1]) - parseSize(j[2]));
        freed += Number((r.out.match(/DLOGS (\d+)/) || [])[1]) || 0;
        freed += Number((r.out.match(/APT (\d+)/) || [])[1]) || 0;
      }
    }
    setLast('cleanup');
    say(`\nKlaar: in totaal ${gb(freed)} vrijgemaakt.\n`);
    ctx.notify.send('server', { title: 'Opgeruimd', body: `${gb(freed)} vrijgemaakt`, url: '/#/server?tab=onderhoud', inFeed: true, level: 'ok' }).catch(() => {});
    return { freed };
  }

  // ------------------------------------------------------------ gezondheidscheck
  const CHECKS = [['disk', 'Schijfruimte'], ['temp', 'Temperatuur'], ['updates', 'Systeemupdates'], ['docker', 'Docker'], ['restarts', 'Containers die blijven herstarten'], ['certs', 'https-certificaten (Caddy)'], ['printer', 'Printer']];
  const healthState = () => store.read('maint-health', { at: 0, checks: CHECKS.map(([id, label]) => ({ id, label, state: 'off', text: 'Nog niet gecontroleerd', at: 0 })) });
  let healthBusy = false;
  function putCheck(c) { store.update('maint-health', healthState(), (h) => { const i = h.checks.findIndex((x) => x.id === c.id); const v = { ...c, label: (CHECKS.find((x) => x[0] === c.id) || [])[1] || c.id, at: Date.now() }; if (i >= 0) h.checks[i] = v; else h.checks.push(v); }); broadcast('maint', { check: c.id }); }
  async function tlsDays(domain) {
    return new Promise((resolve) => {
      const host = CFG.caddyContainer ? CFG.upstreamHost : domain;
      const sock = tls.connect({ host, port: 443, servername: domain, rejectUnauthorized: false, timeout: 6000 }, () => {
        const c = sock.getPeerCertificate(); sock.end();
        if (!c || !c.valid_to) return resolve({ domain, ok: false, why: 'geen certificaat' });
        const valid = c.subjectaltname && c.subjectaltname.includes(domain);
        resolve({ domain, ok: !!valid, days: Math.round((new Date(c.valid_to) - Date.now()) / 864e5), why: valid ? '' : 'certificaat hoort bij een ander domein' });
      });
      sock.on('error', (e) => resolve({ domain, ok: false, why: e.code === 'ECONNREFUSED' ? 'https antwoordt niet' : e.message }));
      sock.on('timeout', () => { sock.destroy(); resolve({ domain, ok: false, why: 'time-out' }); });
    });
  }
  const domains = () => [...new Set([CFG.panelDomain, ...ctx.sites().map((s) => s.domain)].filter(Boolean))];
  const RESTART_CHECK = {
    async run() {
      if (DEMO) return { state: 'ok', text: '6 containers, geen enkele blijft herstarten' };
      const r = await run('docker', ['ps', '-aq'], { quiet: true }); const ids = r.out.split('\n').map((x) => x.trim()).filter(Boolean);
      if (!ids.length) return { state: 'ok', text: 'Geen containers' };
      const ins = await run('docker', ['inspect', '-f', '{{.Name}}|{{.RestartCount}}|{{.State.Status}}|{{.State.StartedAt}}', ...ids], { quiet: true });
      const prev = store.read('maint-restarts', {}); const now = {}; const bad2 = []; const warn = [];
      for (const l of ins.out.split('\n')) {
        const [n, cnt, st, started] = l.split('|'); if (!n) continue; const name = n.replace(/^\//, ''); const c = Number(cnt) || 0;
        now[name] = { c, at: Date.now() };
        if (st === 'restarting') bad2.push(name);
        else if (prev[name] && c - prev[name].c >= 3) warn.push(`${name} (${c - prev[name].c}× sinds vorige controle)`);
        else if (st === 'running' && c >= 5 && Date.now() - new Date(started).getTime() < 15 * 60e3) warn.push(`${name} (${c}× herstart)`);
      }
      store.write('maint-restarts', now);
      if (bad2.length) return { state: 'bad', text: `Blijft herstarten: ${bad2.join(', ')}` };
      if (warn.length) return { state: 'warn', text: `Herstartte meermaals: ${warn.join(', ')}` };
      return { state: 'ok', text: `${ids.length} containers, geen enkele blijft herstarten` };
    },
  };
  async function runCheck(id) {
    try {
      if (id === 'disk') {
        const ds = metrics.live().disks || []; if (!ds.length) return putCheck({ id, state: 'off', text: 'Geen schijven gevonden' });
        const worst = ds.map((d) => ({ ...d, p: d.total ? (d.used / d.total) * 100 : 0 })).sort((a, b) => b.p - a.p)[0];
        return putCheck({ id, state: worst.p >= 95 ? 'bad' : worst.p >= 85 ? 'warn' : 'ok', text: `${worst.mount === '/' ? 'Systeem' : worst.mount}: ${Math.round(worst.p)}% vol · ${gb(worst.free)} vrij${ds.length > 1 ? ` (volste van ${ds.length})` : ''}` });
      }
      if (id === 'temp') {
        const t = (metrics.live().now || {}).temp;
        if (t == null) return putCheck({ id, state: 'off', text: 'Geen sensor gevonden (installeer lm-sensors)' });
        return putCheck({ id, state: t >= 80 ? 'bad' : t >= 70 ? 'warn' : 'ok', text: `Processor ${Math.round(t)} °C${t >= 80 ? ' – te heet, kijk de ventilator na' : t >= 70 ? ' – warm' : ' – normaal'}` });
      }
      if (id === 'updates') {
        let u = updates(); if (!u || Date.now() - u.at > 6 * 3600e3) u = await checkUpdates();
        const n = u.list.length, sec = u.list.filter((x) => x.security).length;
        return putCheck({ id, state: u.rebootRequired ? 'warn' : sec >= 1 ? 'warn' : n > 40 ? 'warn' : 'ok', text: n ? `${n} update${n === 1 ? '' : 's'}${sec ? `, waarvan ${sec} voor veiligheid` : ''}${u.rebootRequired ? ' · herstart nodig' : ''}` : u.rebootRequired ? 'Up-to-date · herstart nodig om af te ronden' : 'Alles is up-to-date' });
      }
      if (id === 'docker') {
        if (DEMO) return putCheck({ id, state: 'ok', text: 'Docker 27.3.1 draait · start mee bij opstarten' });
        const r = await run('docker', ['info', '--format', '{{.ServerVersion}}'], { quiet: true, timeout: 15000 });
        const v = r.out.trim().split('\n').pop();
        return putCheck({ id, state: r.code === 0 ? 'ok' : 'bad', text: r.code === 0 ? `Docker ${v} draait` : `Docker antwoordt niet: ${v.slice(0, 120)}` });
      }
      if (id === 'restarts') return putCheck({ id, ...(await RESTART_CHECK.run()) });
      if (id === 'certs') {
        const ds = domains();
        if (!ds.length) return putCheck({ id, state: 'off', text: 'Geen domeinen ingesteld' });
        if (DEMO) return putCheck({ id, state: 'ok', text: `${ds.length} domeinen · eerste verloopt over 61 dagen (wordt vanzelf vernieuwd)` });
        const res = await Promise.all(ds.map(tlsDays));
        const broken = res.filter((x) => !x.ok || x.days < 0); const soon = res.filter((x) => x.ok && x.days >= 0 && x.days <= 14);
        const min = res.filter((x) => x.ok).sort((a, b) => a.days - b.days)[0];
        if (broken.length) return putCheck({ id, state: 'bad', text: `Probleem: ${broken.map((x) => `${x.domain} (${x.why || 'verlopen'})`).join(', ')}` });
        if (soon.length) return putCheck({ id, state: 'warn', text: `Verloopt binnenkort: ${soon.map((x) => `${x.domain} (${x.days} d)`).join(', ')} – Caddy vernieuwt normaal vanzelf` });
        return putCheck({ id, state: 'ok', text: `${res.length} domein${res.length === 1 ? '' : 'en'} geldig · eerste verloopt over ${min ? min.days : '?'} dagen` });
      }
      if (id === 'printer') {
        if (!ctx.printer) return putCheck({ id, state: 'off', text: 'Niet beschikbaar' });
        return putCheck({ id, ...(await ctx.printer.healthCheck()) });
      }
    } catch (e) { putCheck({ id, state: 'warn', text: `Controle mislukt: ${e.message}` }); }
    return null;
  }
  async function runHealth(ids = CHECKS.map((c) => c[0])) {
    if (healthBusy) return; healthBusy = true;
    store.update('maint-health', healthState(), (h) => { for (const c of h.checks) if (ids.includes(c.id)) c.running = true; });
    broadcast('maint', { health: 'running' });
    try { await Promise.all(ids.map(async (id) => { await runCheck(id); })); store.update('maint-health', healthState(), (h) => { h.at = Date.now(); for (const c of h.checks) delete c.running; }); setLast('health'); }
    finally { healthBusy = false; broadcast('maint', { health: 'done' }); }
  }
  // snelle controles elk uur vanzelf (updates enkel elke 6 uur, want dat vraagt internet)
  setTimeout(() => runHealth(['disk', 'temp', 'docker', 'restarts', 'printer', ...(DEMO ? ['updates', 'certs'] : [])]).catch(() => {}), DEMO ? 2000 : 60e3).unref();
  setInterval(() => runHealth(['disk', 'temp', 'docker', 'restarts', 'printer']).catch(() => {}), 3600e3).unref();
  if (!DEMO) setInterval(() => runHealth(['updates', 'certs']).catch(() => {}), 6 * 3600e3).unref();

  // ------------------------------------------------------------ logs
  async function logSources() {
    const list = [{ id: 'systeem', label: 'Systeem (journal)' }, { id: 'paneel', label: 'Rawendpaneel' }];
    let names = [];
    if (DEMO) names = ['caddy', 'duckdns', 'nextcloud', 'opencloud'];
    else { const r = await run('docker', ['ps', '--format', '{{.Names}}'], { quiet: true }); names = r.out.split('\n').map((x) => x.trim()).filter((x) => x && x !== 'serverpaneel'); }
    for (const n of names.sort()) list.push({ id: `c:${n}`, label: `Container: ${n}` });
    return list;
  }
  async function readLogs(source, { errorsOnly = false, lines = 300 } = {}) {
    lines = Math.max(50, Math.min(2000, Number(lines) || 300));
    if (DEMO) {
      const now = Date.now(); const lv = ['info', 'info', 'info', 'warn', 'info', 'error'];
      const msgs = { systeem: ['systemd[1]: Started Daily apt download activities.', 'kernel: r8169 0000:01:00.0 enp1s0: Link is Up - 1Gbps/Full', 'sshd[2231]: Accepted publickey for rawend from 192.168.50.31', 'CRON[4410]: (root) CMD (test -x /usr/sbin/anacron)', 'dockerd[812]: level=warning msg="Health check for container took longer than expected"', 'smartd[701]: Device: /dev/sda, SMART Usage Attribute: 194 Temperature_Celsius changed from 64 to 63'], paneel: ['Serverpaneel draait op poort 3000', 'Automatisch opstarten ingesteld voor notities-web-1', '[snelheidstest] gemeten 101 Mbit/s', 'Planner: avondoverzicht verstuurd'] };
      const pool = msgs[source] || [`${source.replace(/^c:/, '')}  | GET / 200 12ms`, `${source.replace(/^c:/, '')}  | warning: slow request 1.2s`, `${source.replace(/^c:/, '')}  | error: connection reset by peer`];
      const out = [];
      for (let i = 0; i < 80; i++) { const l = lv[i % lv.length]; if (errorsOnly && l === 'info') continue; out.push(`${new Date(now - (80 - i) * 47e3).toISOString()} ${l === 'error' ? 'FOUT ' : l === 'warn' ? 'LET OP ' : ''}${pool[i % pool.length]}`); }
      return out.join('\n');
    }
    if (source === 'systeem') { const r = await hostRun(`journalctl -n ${lines} --no-pager -o short-iso ${errorsOnly ? '-p warning' : ''} 2>&1`, { timeout: 30e3 }); return r.out; }
    const name = source === 'paneel' ? 'serverpaneel' : source.replace(/^c:/, '');
    if (!/^[\w.-]{1,128}$/.test(name)) throw bad('Onbekende bron');
    const r = await run('docker', ['logs', '--tail', String(lines), '--timestamps', name], { quiet: true, timeout: 20000 });
    let out = r.out;
    if (errorsOnly) out = out.split('\n').filter((l) => /error|fout|fail|fatal|panic|warn|exception|denied|refused|crit/i.test(l)).join('\n');
    return out;
  }

  // ------------------------------------------------------------ routes
  function routes(app) {
    app.get('/api/maint', wrap(async (req, res) => {
      const u = updates();
      res.json({ health: healthState(), healthBusy, last: last(), updates: u ? { at: u.at, count: u.list.length, security: u.list.filter((x) => x.security).length, list: u.list.slice(0, 400), rebootRequired: !!u.rebootRequired } : null, job: busy ? { id: busy.id, kind: busy.kind } : null, demo: DEMO });
    }));
    app.post('/api/maint/health', wrap(async (req, res) => { runHealth().catch(() => {}); res.json({ ok: true }); }));
    app.post('/api/maint/updates/check', wrap(async (req, res) => { const job = startJob('updates-check', 'updates opzoeken', (j, say) => checkUpdates(say).then(() => runCheck('updates'))); res.json({ job: job.id }); }));
    app.post('/api/maint/updates/install', wrap(async (req, res) => {
      await ctx.requireStepUp(req, 'systeemupdates installeren');
      const job = startJob('updates-install', 'updates installeren', installUpdates);
      res.json({ job: job.id });
    }));
    app.get('/api/maint/cleanup', wrap(async (req, res) => res.json(await cleanupInfo())));
    app.post('/api/maint/cleanup', wrap(async (req, res) => {
      const ids = (Array.isArray(req.body.items) ? req.body.items : []).filter((x) => ['images', 'buildcache', 'backups', 'logs', 'apt'].includes(x));
      if (!ids.length) throw bad('Kies minstens één ding om op te ruimen');
      const job = startJob('cleanup', 'opruimen', (j, say) => doCleanup(ids, say));
      res.json({ job: job.id });
    }));
    app.get('/api/maint/jobs/:id', (req, res) => { const j = jobs.get(req.params.id); if (!j) return res.status(404).json({ error: 'Onbekende taak' }); const from = Number(req.query.from) || 0; res.json({ ...j, log: j.log.slice(from), logLen: j.log.length }); });
    app.get('/api/maint/logs/sources', wrap(async (req, res) => res.json(await logSources())));
    app.get('/api/maint/logs', wrap(async (req, res) => { const text = await readLogs(String(req.query.source || 'systeem'), { errorsOnly: req.query.errors === '1', lines: req.query.lines }); setLast('logs'); res.json({ text, at: Date.now() }); }));
    app.post('/api/maint/reboot-done', (req, res) => { setLast('reboot'); res.json({ ok: true }); });
  }
  return { routes, hostRun, hostSpawn, runHealth, setLast };
};
