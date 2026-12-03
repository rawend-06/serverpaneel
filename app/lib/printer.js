'use strict';
/*
 * Printer (Xerox WorkCentre 3325 of een andere netwerkprinter) via CUPS.
 *
 * Hoe het werkt:
 *  - CUPS draait in een eigen container (serverpaneel-printer, zie printer/Dockerfile). Daar zitten ook LibreOffice
 *    (Word/Excel/PowerPoint → PDF), poppler (voorbeeld van elke pagina) en libheif (foto's van een iPhone).
 *  - Het paneel praat met CUPS via IPP (afdrukken, wachtrij, annuleren) en vraagt de status, toner, drum en
 *    paginateller rechtstreeks aan de printer (IPP en SNMP). Staat de printer uit, dan blijft het paneel gewoon werken.
 *  - Bestanden komen in data/printer/docs en worden gewist kort nadat ze afgedrukt zijn.
 *  - Demo: een nagebootste printer (status, toner, wachtrij) zodat je alles op je laptop kan uitproberen.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const ipp = require('./ipp');
const snmp = require('./snmp');

const EXT_OK = /^(pdf|jpe?g|png|gif|webp|heic|heif|tiff?|bmp|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|txt|md)$/i;
const OFFICE = /^(docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|txt|md|html)$/i;
const IMAGE = /^(jpe?g|png|gif|webp|bmp)$/i;
const MEDIA = { a4: 'iso_a4_210x297mm', a5: 'iso_a5_148x210mm', letter: 'na_letter_8.5x11in', legal: 'na_legal_8.5x14in' };
const SIDES = ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge'];
const NUP = [1, 2, 4, 6, 9, 16];

module.exports = function printer(ctx) {
  const { CFG, DEMO, store, wrap, bad, run, broadcast } = ctx;
  const CONTAINER = process.env.PRINTER_CONTAINER || 'serverpaneel-printer';
  const CUPS = process.env.CUPS_URL || `http://${CONTAINER}:631`;
  const DIR = path.join(CFG.dataDir, 'printer'); const DOCS = path.join(DIR, 'docs');
  fs.mkdirSync(DOCS, { recursive: true });
  // in de demo staat er meteen een (nagebootste) printer klaar op het voorbeeldnetwerk
  const cfg = () => ({ ip: process.env.PRINTER_IP || (DEMO ? '192.168.50.18' : ''), queue: 'xerox', community: 'public', maxMb: 50, keepMin: 15, ...(DEMO ? { driver: 'driverless', driverNote: 'Demo: nagebootste Xerox WorkCentre 3325 (driverless via AirPrint).' } : {}), ...(store.read('printer-cfg', {})) });
  const saveCfg = (patch) => store.update('printer-cfg', {}, (c) => Object.assign(c, patch));

  // ------------------------------------------------------------ admin-wachtwoord versleuteld bewaren (AES-256-GCM)
  const KEY_FILE = path.join(CFG.dataDir, 'secret.key');
  const key = () => { try { return fs.readFileSync(KEY_FILE); } catch { const k = crypto.randomBytes(32); fs.writeFileSync(KEY_FILE, k, { mode: 0o600 }); return k; } };
  const enc = (t) => { if (!t) return ''; const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv); const ct = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
  const dec = (s) => { if (!s) return ''; try { const b = Buffer.from(s, 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', key(), b.slice(0, 12)); d.setAuthTag(b.slice(12, 28)); return Buffer.concat([d.update(b.slice(28)), d.final()]).toString('utf8'); } catch { return ''; } };
  const auth = () => { const c = cfg(); return c.adminUser ? { user: c.adminUser, pass: dec(c.adminPassEnc) } : null; };

  // ------------------------------------------------------------ kleine takenlijst (installeren, instellen) met live uitvoer
  const jobs = new Map(); let busyJob = null;
  function startTask(title, fn) {
    if (busyJob) throw bad(`Er loopt al iets voor de printer (${busyJob.title}).`, 409);
    const job = { id: crypto.randomBytes(6).toString('hex'), title, status: 'running', log: '', started: Date.now() };
    jobs.set(job.id, job); busyJob = job;
    const say = (s) => { job.log += s.endsWith('\n') ? s : `${s}\n`; };
    Promise.resolve().then(() => fn(job, say)).then((r) => { job.status = 'ok'; job.result = r || null; })
      .catch((e) => { job.status = 'error'; job.error = e.message; say(`!! ${e.message}`); })
      .finally(() => { job.finished = Date.now(); busyJob = null; broadcast('printer', { task: job.id }); if (jobs.size > 20) jobs.delete(jobs.keys().next().value); });
    return job;
  }

  // ------------------------------------------------------------ CUPS-container
  let instCache = { t: 0, v: null };
  async function installed(force) {
    if (DEMO) return true;
    if (!force && Date.now() - instCache.t < 30000) return instCache.v;
    const r = await run('docker', ['inspect', '-f', '{{.State.Running}}', CONTAINER], { quiet: true, timeout: 10000 });
    instCache = { t: Date.now(), v: r.code === 0 ? (r.out.trim() === 'true' ? true : 'stopped') : false };
    return instCache.v;
  }
  const uidArgs = () => (typeof process.getuid === 'function' ? ['-u', `${process.getuid()}:${process.getgid()}`] : []);
  const execIn = (args, { asUser = false, timeout = 120000, job } = {}) => run('docker', ['exec', ...(asUser ? [...uidArgs(), '-e', 'HOME=/tmp/rp-home'] : []), CONTAINER, ...args], { quiet: !job, job, timeout });
  const queueUrl = () => `${CUPS}/printers/${cfg().queue}`;

  // ------------------------------------------------------------ status van de printer zelf (IPP + SNMP)
  const IPP_ATTRS = ['printer-state', 'printer-state-reasons', 'printer-state-message', 'marker-names', 'marker-levels', 'marker-types', 'marker-high-levels', 'printer-make-and-model', 'printer-info', 'printer-is-accepting-jobs', 'document-format-supported', 'ipp-features-supported', 'ipp-versions-supported', 'media-source-supported', 'sides-supported', 'printer-firmware-string-version', 'printer-uptime'];
  async function probeIpp(ip) {
    const paths = [cfg().ippPath, '/ipp/print', '/ipp', '/'].filter((v, i, a) => v && a.indexOf(v) === i);
    let lastErr = null;
    for (const p of paths) {
      try { const r = await ipp.request(`ipp://${ip}:631${p}`, 'Get-Printer-Attributes', { operation: [['keyword', 'requested-attributes', IPP_ATTRS]] }, { timeout: 3500, auth: auth() }); if (cfg().ippPath !== p) saveCfg({ ippPath: p }); return r.printer; }
      catch (e) { lastErr = e; if (['TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED'].includes(e.code)) break; }
    }
    throw lastErr || new Error('Geen antwoord');
  }
  // sup = prtMarkerSuppliesTable, inp = prtInputTable (papierladen)
  const OID = { sysDescr: '1.3.6.1.2.1.1.1.0', hrStatus: '1.3.6.1.2.1.25.3.5.1.1.1', hrErr: '1.3.6.1.2.1.25.3.5.1.2.1', devStatus: '1.3.6.1.2.1.25.3.2.1.5.1', pages: '1.3.6.1.2.1.43.10.2.1.4.1.1', sup: '1.3.6.1.2.1.43.11.1.1', inp: '1.3.6.1.2.1.43.8.2.1' }; // SNMP-OID's, geen IP-adressen (geheim-ok)
  const str = (v) => (Buffer.isBuffer(v) ? v.toString('latin1').replace(/\0/g, '').trim() : v == null ? '' : String(v));
  const pct = (lv, mx) => (typeof lv === 'number' && typeof mx === 'number' && lv >= 0 && mx > 0 ? Math.max(0, Math.min(100, Math.round((lv / mx) * 100))) : null);
  async function probeSnmp(ip) {
    const c = cfg().community || 'public';
    const base = await snmp.get(ip, c, [OID.sysDescr, OID.hrStatus, OID.hrErr, OID.devStatus, OID.pages], { timeout: 1800 });
    if (!base.length) throw new Error('SNMP: geen antwoord');
    const by = Object.fromEntries(base.map((v) => [v.oid, v.value]));
    // per kolom een tabel "index → waarde", zodat naam, niveau en maximum altijd bij dezelfde rij horen (ook als een rij ontbreekt)
    const col = async (o, max = 12) => { const b = `${o}.1`; const l = await snmp.walk(ip, c, b, { max, timeout: 1800 }).catch(() => []); return new Map(l.map((v) => [v.oid.slice(b.length + 1), v.value])); };
    const [sClass, sType, sDesc, sMax, sLvl, iType, iMax, iLvl, iName, iDesc] = await Promise.all([
      col(`${OID.sup}.4`), col(`${OID.sup}.5`), col(`${OID.sup}.6`), col(`${OID.sup}.8`), col(`${OID.sup}.9`),
      col(`${OID.inp}.2`, 8), col(`${OID.inp}.9`, 8), col(`${OID.inp}.10`, 8), col(`${OID.inp}.13`, 8), col(`${OID.inp}.18`, 8)]);
    const supplies = [...sDesc.keys()].filter((k) => sClass.get(k) !== 3).map((k) => { // klasse 3 = opvangbak (afvaltoner), geen voorraad
      const name = str(sDesc.get(k)); const ty = sType.get(k); const lv = sLvl.get(k);
      return { name, kind: ty === 4 ? 'other' : kindOf(name, ty === 3 || ty === 21 ? 'toner' : ty === 9 ? 'opc' : ''), level: pct(lv, sMax.get(k)), someLeft: lv === -3 };
    });
    const trays = [...new Set([...iLvl.keys(), ...iName.keys()])].map((k) => {
      const name = str(iName.get(k)) || str(iDesc.get(k)) || `Lade ${k}`; const lv = iLvl.get(k); const mx = iMax.get(k);
      return { name, manual: iType.get(k) === 5 || /manual|by-?pass|\bmpt?\b|multi|handinvoer/i.test(name), state: lv === 0 ? 'empty' : lv > 0 || lv === -3 ? 'ok' : 'unknown', level: pct(lv, mx) };
    });
    const e = by[OID.hrErr]; const b0 = Buffer.isBuffer(e) ? e[0] || 0 : 0; const b1 = Buffer.isBuffer(e) ? e[1] || 0 : 0;
    return {
      model: str(by[OID.sysDescr]),
      busy: by[OID.hrStatus] === 4, warming: by[OID.hrStatus] === 5,
      devStatus: typeof by[OID.devStatus] === 'number' ? by[OID.devStatus] : null, // 2 = in orde, 3 = waarschuwing, 5 = defect/gestopt
      bits: { lowPaper: !!(b0 & 0x80), noPaper: !!(b0 & 0x40), lowToner: !!(b0 & 0x20), noToner: !!(b0 & 0x10), doorOpen: !!(b0 & 0x08), jam: !!(b0 & 0x04), offline: !!(b0 & 0x02), trayEmpty: !!(b1 & 0x04) },
      pages: typeof by[OID.pages] === 'number' ? by[OID.pages] : null, supplies, trays,
    };
  }
  function kindOf(name, type) { const s = `${name} ${type}`.toLowerCase(); if (/toner/.test(s) && !/waste|afval|collect|opvang/.test(s)) return 'toner'; if (/opc|drum|imaging|photo ?conductor|beeldeenheid/.test(s)) return 'drum'; return 'other'; }
  // printer-state-reasons mét ernst: "-report" is enkel info, "-warning" een waarschuwing, "-error" (of geen achtervoegsel) een echte fout
  const SEV = { report: 1, warning: 2, error: 3 };
  function reasonsOf(r) {
    const m = new Map();
    for (const x of ipp.asList(r)) {
      const [, k, sev = 'error'] = String(x).match(/^(.*?)(?:-(error|warning|report))?$/) || [];
      if (k && k !== 'none' && (!m.has(k) || SEV[sev] > SEV[m.get(k)])) m.set(k, sev);
    }
    return m;
  }

  /*
   * Van ruwe antwoorden naar betrouwbare vlaggen. Waarom zo voorzichtig:
   *  - de handinvoer is bijna altijd leeg; dat is geen "papier op"
   *  - veel printers zetten SNMP-foutbits ook in slaapstand of na het opwarmen; die tellen dus enkel als de printer zelf ook
   *    zegt dat hij gestopt is (hrDeviceStatus "down"), en enkel als IPP niet antwoordt (IPP is veel preciezer)
   *  - een tonerniveau dat we echt kunnen uitlezen gaat altijd voor op een losse vlag
   */
  function combine(ippV, snmpV) {
    const R = ippV ? reasonsOf(ippV['printer-state-reasons']) : new Map();
    const err = (...ks) => ks.some((k) => R.get(k) === 'error');
    const warn = (...ks) => ks.some((k) => R.has(k) && R.get(k) !== 'report');
    const f = {};
    if (ippV) {
      f.noPaper = err('media-empty', 'media-needed');
      f.trayEmpty = !f.noPaper && warn('media-empty', 'media-needed');
      f.lowPaper = warn('media-low');
      f.jam = warn('media-jam');
      f.doorOpen = warn('door-open', 'cover-open', 'interlock-open');
      f.noToner = err('toner-empty', 'marker-supply-empty');
      f.lowToner = warn('toner-low', 'marker-supply-low') || (!f.noToner && warn('toner-empty', 'marker-supply-empty'));
    }
    if (snmpV) {
      const b = snmpV.bits; const down = snmpV.devStatus === 5; const warning = down || snmpV.devStatus === 3;
      if (!ippV && down) Object.assign(f, { noPaper: b.noPaper, jam: b.jam, doorOpen: b.doorOpen, noToner: b.noToner });
      if (!ippV && warning) Object.assign(f, { lowPaper: b.lowPaper, lowToner: b.lowToner, trayEmpty: b.trayEmpty });
      // papierladen: zit er papier in een gewone lade, dan is het papier niet op (tenzij de printer het zelf als fout meldt)
      const main = (snmpV.trays || []).filter((t) => !t.manual && t.state !== 'unknown');
      if (main.length) {
        const allEmpty = main.every((t) => t.state === 'empty');
        if (!allEmpty && !err('media-empty', 'media-needed')) f.noPaper = false;
        if (allEmpty && (R.has('media-empty') || R.has('media-needed') || warning)) f.noPaper = true;
        if (!f.noPaper && main.some((t) => t.state === 'empty')) f.trayEmpty = true;
      }
    }
    return f;
  }
  // een vlag gaat pas aan als hij minstens twee keer na elkaar en 40 s lang gezien is, en pas uit na twee keer niet meer
  const seen = {};
  function stabilize(raw, now = Date.now()) {
    const out = {};
    for (const k of new Set([...Object.keys(raw), ...Object.keys(seen)])) {
      const s = seen[k] || (seen[k] = { on: false, hits: 0, firstHit: 0, misses: 0, firstMiss: 0 });
      if (raw[k]) { s.misses = 0; if (!s.hits++) s.firstHit = now; if (!s.on && (DEMO || (s.hits >= 2 && now - s.firstHit >= 40e3))) s.on = true; }
      else { s.hits = 0; if (!s.misses++) s.firstMiss = now; if (s.on && (DEMO || (s.misses >= 2 && now - s.firstMiss >= 40e3))) s.on = false; }
      if (s.on) out[k] = true;
    }
    return out;
  }
  // laatste geslaagde antwoord per bron: valt IPP of SNMP één keer weg (bv. net in slaapstand), dan springt de status niet heen en weer
  const lastSrc = { ipp: null, snmp: null };
  const useSrc = (k, r) => { if (r.status === 'fulfilled') { lastSrc[k] = { at: Date.now(), v: r.value }; return { v: r.value, fresh: true }; } return lastSrc[k] && Date.now() - lastSrc[k].at < 3 * 60e3 ? { v: lastSrc[k].v, fresh: false } : { v: null, fresh: false }; };

  // ------------------------------------------------------------ nagebootste printer (demo)
  const demo = { toner: 12, drum: 64, pages: 12873, state: 'idle', sleeping: false, lastJob: Date.now() - 40 * 60e3, paperOut: false };
  // ------------------------------------------------------------ huidige toestand
  let st = { at: 0, online: false, configured: false };
  function display(s) {
    const f = s.flags || {};
    if (!s.configured) return { key: 'none', label: 'Nog niet ingesteld', detail: 'Vul het IP-adres in bij Instellingen → Printer', tone: 'off', icon: 'printer' };
    if (!s.online) return { key: 'offline', label: 'Offline', detail: 'De printer staat uit of is niet bereikbaar', tone: 'off', icon: 'plug' };
    if (f.jam) return { key: 'jam', label: 'Papierstoring', detail: 'Open de printer en haal het papier eruit', tone: 'bad', icon: 'alert' };
    if (f.doorOpen) return { key: 'door', label: 'Klep open', detail: 'Sluit de klep van de printer', tone: 'warn', icon: 'alert' };
    if (f.noToner) return { key: 'notoner', label: 'Toner op', detail: 'Plaats een nieuwe tonercassette', tone: 'bad', icon: 'toner' };
    if (f.noPaper) return { key: 'paper', label: 'Papier op', detail: 'Leg papier in de lade', tone: 'warn', icon: 'alert' };
    if (s.state === 'processing' || s.busy) return { key: 'busy', label: 'Bezig met afdrukken', detail: s.message || 'Even geduld', tone: 'busy', icon: 'printer' };
    if (s.sleeping) return { key: 'sleep', label: 'Slaapstand', detail: 'Wordt vanzelf wakker bij een afdruk', tone: 'sleep', icon: 'sleep' };
    if (s.state === 'stopped') return { key: 'stopped', label: 'Gestopt', detail: s.message || 'De printer meldt een probleem', tone: 'warn', icon: 'alert' };
    const empty = (s.trays || []).filter((t) => t.state === 'empty').map((t) => t.name);
    const note = f.lowPaper ? 'Papier bijna op' : f.lowToner ? 'Toner bijna op' : f.trayEmpty && empty.length ? `Klaar · leeg: ${empty.join(', ')}` : 'Klaar om af te drukken';
    return { key: 'ready', label: 'Klaar', detail: note, tone: f.lowPaper ? 'warn' : 'ok', icon: 'check' };
  }
  async function poll() {
    const c = cfg();
    const next = { at: Date.now(), configured: !!c.ip, ip: c.ip, online: false, flags: {}, supplies: [], pages: null, model: c.model || '', state: 'unknown', reasons: [], message: '', sleeping: false };
    if (!c.ip) { st = next; return st; }
    if (DEMO) {
      const sleeping = demo.state === 'idle' && Date.now() - demo.lastJob > 30 * 60e3;
      Object.assign(next, { online: true, model: 'Xerox WorkCentre 3325 (demo)', state: demo.state, busy: demo.state === 'processing', sleeping, pages: demo.pages, flags: { noPaper: demo.paperOut, lowToner: demo.toner <= 15 },
        trays: [{ name: 'Lade 1', manual: false, state: demo.paperOut ? 'empty' : 'ok', level: demo.paperOut ? 0 : 60 }, { name: 'Handinvoer', manual: true, state: 'empty', level: 0 }],
        supplies: [{ name: 'Tonercassette (zwart)', kind: 'toner', level: Math.round(demo.toner) }, { name: 'Drum (beeldeenheid)', kind: 'drum', level: Math.round(demo.drum) }], message: demo.state === 'processing' ? 'Pagina wordt afgedrukt' : '' });
    } else {
      const [ri, rs] = await Promise.allSettled([probeIpp(c.ip), probeSnmp(c.ip)]);
      const I = useSrc('ipp', ri), S = useSrc('snmp', rs);
      next.online = I.fresh || S.fresh; next.ipp = !!I.v; next.snmp = !!S.v;
      if (I.v) {
        const p = I.v; const R = reasonsOf(p['printer-state-reasons']);
        next.state = ipp.PRINTER_STATE[p['printer-state']] || 'unknown'; next.message = p['printer-state-message'] || '';
        next.reasons = [...R].filter(([, sev]) => sev !== 'report').map(([k, sev]) => `${k}-${sev}`);
        next.model = p['printer-make-and-model'] || next.model;
        const names = ipp.asList(p['marker-names']), levels = ipp.asList(p['marker-levels']), types = ipp.asList(p['marker-types']);
        next.supplies = names.map((n, k) => ({ name: String(n), kind: /waste/.test(types[k] || '') ? 'other' : kindOf(n, types[k] || ''), level: typeof levels[k] === 'number' && levels[k] >= 0 ? Math.min(100, levels[k]) : null, someLeft: levels[k] === -3 }));
        next.sleeping = [...R.keys()].some((x) => /sleep|power-?sav|energy/.test(x)) || /sleep|slaap|energ|power sav/i.test(next.message);
        next.formats = ipp.asList(p['document-format-supported']); next.features = ipp.asList(p['ipp-features-supported']);
      }
      if (S.v) {
        const v = S.v;
        if (!next.model) next.model = v.model;
        next.pages = v.pages; next.trays = v.trays;
        if (v.busy && next.state !== 'processing') next.busy = true;
        // SNMP weet meestal meer over de drum dan IPP, en geeft vaak een preciezer niveau (IPP rondt soms af op 10%)
        for (const sup of v.supplies) {
          if (sup.kind === 'other') continue;
          const have = next.supplies.find((x) => x.kind === sup.kind);
          if (!have) next.supplies.push(sup); else if (sup.level != null) have.level = sup.level;
        }
      }
      next.rawFlags = combine(I.v, S.v);
      // een echt uitgelezen tonerniveau gaat voor: 40% toner is nooit "toner op", ook al zet de printer een vlag
      const toner = next.supplies.find((x) => x.kind === 'toner');
      if (toner && toner.level != null) { if (toner.level > 5) next.rawFlags.noToner = false; next.rawFlags.lowToner = toner.level <= 15; }
      else if (toner && toner.someLeft) next.rawFlags.noToner = false;
      if (next.model && next.model !== c.model) saveCfg({ model: next.model });
    }
    if (DEMO) next.rawFlags = next.flags;
    // enkel bijwerken als de printer antwoordt; offline blijven de laatst gekende vlaggen staan
    next.flags = next.online ? stabilize(next.rawFlags || {}) : (st.flags || {});
    const prevKey = st.display && st.display.key;
    next.display = display(next);
    st = next;
    watch(next);
    if (prevKey !== next.display.key) broadcast('printer', { state: next.display.key });
    return st;
  }

  // ------------------------------------------------------------ CUPS-wachtrij
  let queueCache = { t: 0, v: null };
  async function queueInfo(force) {
    if (DEMO) return { ok: true, state: 'idle', accepting: true, message: '', driver: cfg().driver || 'driverless', trays: ['auto', 'tray-1', 'manual'], media: ['a4', 'a5', 'letter', 'legal'], sides: SIDES };
    if (!force && queueCache.v && Date.now() - queueCache.t < 30000) return queueCache.v;
    let v;
    try {
      const r = await ipp.request(queueUrl(), 'Get-Printer-Attributes', { operation: [['keyword', 'requested-attributes', ['printer-state', 'printer-state-message', 'printer-is-accepting-jobs', 'media-source-supported', 'media-supported', 'sides-supported', 'printer-make-and-model', 'queued-job-count']]] }, { timeout: 4000 });
      const p = r.printer;
      v = { ok: true, state: ipp.PRINTER_STATE[p['printer-state']] || 'unknown', accepting: p['printer-is-accepting-jobs'] !== false, message: p['printer-state-message'] || '', makeModel: p['printer-make-and-model'] || '', queued: p['queued-job-count'] || 0,
        trays: ['auto', ...ipp.asList(p['media-source-supported']).filter((x) => x && x !== 'auto')], media: Object.keys(MEDIA).filter((k) => !p['media-supported'] || ipp.asList(p['media-supported']).some((m) => String(m).startsWith(MEDIA[k].split('_').slice(0, 2).join('_')))), sides: ipp.asList(p['sides-supported']).filter((x) => SIDES.includes(x)) };
      if (!v.sides.length) v.sides = ['one-sided'];
      if (!v.media.length) v.media = ['a4'];
    } catch (e) { v = { ok: false, error: e.code === 'IPP' && e.status === 0x0406 ? 'De wachtrij bestaat nog niet. Klik op "Printer instellen".' : e.message, trays: ['auto'], media: ['a4', 'a5', 'letter', 'legal'], sides: SIDES }; }
    queueCache = { t: Date.now(), v };
    return v;
  }

  // ------------------------------------------------------------ documenten (omzetten, voorbeeld)
  const docs = () => store.read('print-docs', []);
  const docDir = (id) => path.join(DOCS, id);
  const getDoc = (id) => docs().find((d) => d.id === id);
  const patchDoc = (id, p) => store.update('print-docs', [], (l) => { const d = l.find((x) => x.id === id); if (d) Object.assign(d, p); });
  const countPdfPages = (file) => { try { const s = fs.readFileSync(file, 'latin1'); const m = s.match(/\/Type\s*\/Page(?!s)\b/g); return m ? m.length : 1; } catch { return 1; } };
  let convQueue = Promise.resolve(); // één tegelijk, zodat de server niet overbelast raakt
  function enqueueConvert(id) { convQueue = convQueue.then(() => convert(id)).catch(() => {}); return convQueue; }
  async function convert(id) {
    const d = getDoc(id); if (!d) return;
    const dir = docDir(id); const src = path.join(dir, `bron.${d.ext}`);
    patchDoc(id, { status: 'converting' }); broadcast('printer', { doc: id });
    try {
      if (DEMO) {
        await new Promise((r) => setTimeout(r, OFFICE.test(d.ext) ? 1800 : 500));
        if (d.ext === 'pdf') { fs.copyFileSync(src, path.join(dir, 'doc.pdf')); patchDoc(id, { status: 'ready', pages: countPdfPages(src), preview: 'pdf' }); }
        else if (IMAGE.test(d.ext)) patchDoc(id, { status: 'ready', pages: 1, preview: 'image' });
        else if (d.ext === 'html') patchDoc(id, { status: 'ready', pages: Math.max(1, Math.ceil(fs.statSync(src).size / 3500)), preview: 'html' });
        else if (d.ext === 'txt' || d.ext === 'md') patchDoc(id, { status: 'ready', pages: Math.max(1, Math.ceil(fs.readFileSync(src, 'utf8').split('\n').length / 55)), preview: 'text' });
        else patchDoc(id, { status: 'ready', pages: 2, preview: 'none', note: 'In de demo wordt dit bestand niet echt omgezet. Op je server maakt LibreOffice er een PDF van, met een voorbeeld van elke pagina.' });
      } else {
        if ((await installed()) !== true) throw new Error('De printerdienst draait niet. Installeer of start hem bij Instellingen → Printer.');
        const r = await execIn(['rp-convert', `/spool/docs/${id}/bron.${d.ext}`, `/spool/docs/${id}`], { asUser: true, timeout: 4 * 60e3 });
        const kv = Object.fromEntries(r.out.split('\n').map((l) => l.trim().match(/^([A-Z]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
        if (r.code !== 0 || kv.ERROR || !fs.existsSync(path.join(dir, 'doc.pdf'))) throw new Error(kv.ERROR || `Omzetten mislukt: ${r.out.trim().split('\n').slice(-2).join(' ').slice(0, 200)}`);
        const previews = fs.readdirSync(dir).filter((f) => /^p-\d+\.png$/.test(f)).length;
        patchDoc(id, { status: 'ready', pages: Number(kv.PAGES) || previews || 1, landscape: kv.ORIENT === 'landscape', preview: previews ? 'png' : 'pdf', previews });
      }
    } catch (e) { patchDoc(id, { status: 'error', error: e.message }); }
    broadcast('printer', { doc: id });
  }
  function textHtml(title, body) {
    return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title}</title><style>
      @page { size: A4; margin: 18mm 16mm; } body { font-family: "Liberation Sans", "DejaVu Sans", Arial, sans-serif; font-size: 11pt; line-height: 1.5; color: #000; }
      h1 { font-size: 17pt; margin: 0 0 4mm; } h2 { font-size: 13.5pt; margin: 5mm 0 2mm; } h3 { font-size: 12pt; margin: 4mm 0 1.5mm; }
      .meta { color: #444; font-size: 9pt; margin-bottom: 5mm; } ul { padding-left: 6mm; } li { margin: 1mm 0; } .chk { list-style: none; margin-left: -6mm; }
      table { border-collapse: collapse; width: 100%; } td, th { border-bottom: 0.3mm solid #999; padding: 1.5mm 1mm; text-align: left; vertical-align: top; } pre { white-space: pre-wrap; font-family: "DejaVu Sans Mono", monospace; font-size: 9.5pt; }
    </style></head><body>${body}</body></html>`;
  }
  async function addDoc({ name, ext, size, write }) {
    const id = crypto.randomBytes(8).toString('hex');
    fs.mkdirSync(docDir(id), { recursive: true });
    await write(path.join(docDir(id), `bron.${ext}`));
    const d = { id, name: String(name).slice(0, 160), ext, size, status: 'waiting', pages: null, createdAt: Date.now() };
    store.update('print-docs', [], (l) => { l.push(d); if (l.length > 200) l.splice(0, l.length - 200); });
    enqueueConvert(id);
    return d;
  }
  function removeDoc(id) { try { fs.rmSync(docDir(id), { recursive: true, force: true }); } catch { /* */ } patchDoc(id, { deleted: true, deletedAt: Date.now() }); }
  // opruimen: afgedrukte bestanden na keepMin minuten, nooit afgedrukte na 24 uur, oude regels na 30 dagen
  function sweep() {
    const now = Date.now(); const keepMs = (cfg().keepMin || 15) * 60e3; const list = jobsList();
    for (const d of docs()) {
      if (d.deleted) continue;
      const js = list.filter((j) => j.docId === d.id);
      const active = js.some((j) => ['waiting', 'printing', 'held', 'stopped'].includes(j.status));
      const lastDone = Math.max(0, ...js.filter((j) => j.doneAt).map((j) => j.doneAt));
      if (!active && ((js.length && lastDone && now - lastDone > keepMs) || (!js.length && now - d.createdAt > 24 * 3600e3))) removeDoc(d.id);
    }
    store.update('print-docs', [], (l) => { const keep = l.filter((d) => !d.deleted || now - (d.deletedAt || 0) < 30 * 864e5); l.splice(0, l.length, ...keep); });
    // mappen zonder registratie (bv. na een crash) ook wissen
    try { const known = new Set(docs().filter((d) => !d.deleted).map((d) => d.id)); for (const f of fs.readdirSync(DOCS)) if (!known.has(f)) fs.rmSync(path.join(DOCS, f), { recursive: true, force: true }); } catch { /* */ }
  }
  setInterval(sweep, 60e3).unref(); setTimeout(sweep, 15000).unref();

  // ------------------------------------------------------------ afdrukopdrachten
  const jobsList = () => store.read('print-jobs', []);
  const patchJob = (id, p) => store.update('print-jobs', [], (l) => { const j = l.find((x) => x.id === id); if (j) Object.assign(j, p); });
  const TERMINAL = new Set(['done', 'canceled', 'error']);
  const STATE_MAP = { pending: 'waiting', held: 'held', processing: 'printing', stopped: 'stopped', canceled: 'canceled', aborted: 'error', completed: 'done' };
  function parsePages(s, max) {
    const v = String(s || '').replace(/\s/g, ''); if (!v) return null;
    const out = [];
    for (const part of v.split(/[,;]/)) {
      const m = part.match(/^(\d+)(?:-(\d+)?)?$/); if (!m) throw bad(`"${part}" is geen geldige pagina (bv. 1-3,5)`);
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : part.endsWith('-') ? max || a : a;
      if (a < 1 || b < a) throw bad(`"${part}": begin bij 1, en eerst het kleinste getal`);
      if (max && a > max) throw bad(`Het document heeft maar ${max} ${max === 1 ? 'pagina' : "pagina's"}`);
      out.push([a, max ? Math.min(b, max) : b]);
    }
    return out;
  }
  const countSelected = (ranges, pages) => (ranges ? ranges.reduce((a, [x, y]) => a + (y - x + 1), 0) : pages || 1);
  function cleanOpts(o, d, q) {
    const copies = Math.max(1, Math.min(99, Number(o.copies) || 1));
    const ranges = parsePages(o.pages, d.pages);
    const sides = SIDES.includes(o.sides) ? o.sides : 'one-sided';
    const orientation = ['portrait', 'landscape'].includes(o.orientation) ? o.orientation : 'auto';
    const media = MEDIA[o.media] ? o.media : 'a4';
    const numberUp = NUP.includes(Number(o.numberUp)) ? Number(o.numberUp) : 1;
    const tray = o.tray && o.tray !== 'auto' && (!q || (q.trays || []).includes(o.tray)) ? o.tray : 'auto';
    const sel = countSelected(ranges, d.pages);
    const sheetsPer = Math.ceil(sel / numberUp);
    return { copies, pages: String(o.pages || '').replace(/\s/g, ''), ranges, sides, orientation, media, numberUp, tray, sheets: (sides === 'one-sided' ? sheetsPer : Math.ceil(sheetsPer / 2)) * copies, impressions: sheetsPer * copies };
  }
  async function submit(d, opts, { reprintOf = null } = {}) {
    const c = cfg(); if (!c.ip) throw bad('Stel eerst je printer in bij Instellingen → Printer');
    const q = await queueInfo();
    const o = cleanOpts(opts, d, q);
    const job = { id: crypto.randomBytes(6).toString('hex'), cupsId: null, docId: d.id, name: d.name, pages: d.pages, opts: o, status: 'waiting', message: '', at: Date.now(), doneAt: null, reprintOf };
    if (DEMO) {
      store.update('print-jobs', [], (l) => { l.push(job); if (l.length > 300) l.splice(0, l.length - 300); });
      demoRun(job);
    } else {
      if ((await installed()) !== true) throw bad('De printerdienst draait niet. Installeer of start hem bij Instellingen → Printer.');
      if (!q.ok) throw bad(q.error || 'De wachtrij is niet klaar');
      const file = path.join(docDir(d.id), d.ext === 'pdf' && !fs.existsSync(path.join(docDir(d.id), 'doc.pdf')) ? `bron.pdf` : 'doc.pdf');
      if (!fs.existsSync(file)) throw bad('Het bestand is niet meer beschikbaar (al gewist na het afdrukken). Kies het opnieuw.');
      const jobAttrs = [['integer', 'copies', o.copies], ['keyword', 'sides', o.sides], ['keyword', 'media', MEDIA[o.media]], ['keyword', 'print-color-mode', 'monochrome']];
      if (o.ranges) jobAttrs.push(['rangeOfInteger', 'page-ranges', o.ranges]);
      if (o.orientation !== 'auto') jobAttrs.push(['enum', 'orientation-requested', o.orientation === 'landscape' ? 4 : 3]);
      if (o.numberUp > 1) jobAttrs.push(['integer', 'number-up', o.numberUp]);
      if (o.tray !== 'auto') jobAttrs.push(['keyword', 'media-source', o.tray]);
      const r = await ipp.request(queueUrl(), 'Print-Job', { operation: [['name', 'requesting-user-name', 'rawendpaneel'], ['name', 'job-name', d.name.slice(0, 120)], ['mimeMediaType', 'document-format', 'application/pdf']], job: jobAttrs }, { data: fs.readFileSync(file), timeout: 60000 });
      job.cupsId = (r.jobs[0] && r.jobs[0]['job-id']) || null;
      store.update('print-jobs', [], (l) => { l.push(job); if (l.length > 300) l.splice(0, l.length - 300); });
      setTimeout(syncJobs, 1200);
    }
    broadcast('printer', { job: job.id });
    return job;
  }
  // demo: wacht even, drukt pagina per pagina af, en telt mee in de paginateller en de toner
  function demoRun(job) {
    const step = async () => {
      const j = jobsList().find((x) => x.id === job.id); if (!j || TERMINAL.has(j.status)) return;
      if (j.status === 'waiting') { demo.state = 'processing'; demo.lastJob = Date.now(); patchJob(j.id, { status: 'printing', message: 'Wordt afgedrukt' }); poll(); broadcast('printer', { job: j.id }); setTimeout(step, 900 + 650 * (j.opts.impressions || 1)); return; }
      demo.pages += j.opts.impressions || 1; demo.toner = Math.max(1, demo.toner - 0.05 * (j.opts.impressions || 1)); demo.drum = Math.max(1, demo.drum - 0.02 * (j.opts.impressions || 1)); demo.lastJob = Date.now();
      patchJob(j.id, { status: 'done', message: '', doneAt: Date.now(), printed: j.opts.impressions });
      if (!jobsList().some((x) => x.status === 'printing' || x.status === 'waiting')) demo.state = 'idle';
      poll(); broadcast('printer', { job: j.id });
      const next = jobsList().find((x) => x.status === 'waiting'); if (next) setTimeout(() => demoRun(next), 400);
    };
    const active = jobsList().find((x) => x.status === 'printing' && x.id !== job.id);
    if (!active) setTimeout(step, 1200);
  }
  let syncT = null;
  async function syncJobs() {
    clearTimeout(syncT);
    try {
      if (!DEMO && cfg().ip && (await installed()) === true) {
        const r = await ipp.request(queueUrl(), 'Get-Jobs', { operation: [['keyword', 'which-jobs', 'all'], ['boolean', 'my-jobs', false], ['integer', 'limit', 60], ['keyword', 'requested-attributes', ['job-id', 'job-state', 'job-state-message', 'job-printer-state-message', 'job-impressions-completed', 'time-at-completed', 'job-state-reasons']]] }, { timeout: 5000 });
        const byId = new Map(r.jobs.map((j) => [j['job-id'], j]));
        let changed = false;
        store.update('print-jobs', [], (l) => {
          for (const j of l) {
            if (!j.cupsId || TERMINAL.has(j.status)) continue;
            const c = byId.get(j.cupsId);
            if (!c) { if (Date.now() - j.at > 10 * 60e3) { j.status = 'done'; j.doneAt = j.doneAt || Date.now(); changed = true; } continue; }
            const s = STATE_MAP[ipp.JOB_STATE[c['job-state']]] || j.status;
            const msg = c['job-printer-state-message'] || c['job-state-message'] || '';
            if (s !== j.status || msg !== j.message) { j.status = s; j.message = msg; j.printed = c['job-impressions-completed'] || j.printed; if (TERMINAL.has(s)) j.doneAt = Date.now(); changed = true; }
          }
        });
        if (changed) broadcast('printer', { jobs: true });
      }
    } catch { /* volgende keer */ }
    const active = jobsList().some((j) => !TERMINAL.has(j.status));
    syncT = setTimeout(syncJobs, active ? 3000 : 30000); syncT.unref();
  }
  setTimeout(syncJobs, 8000).unref();

  // ------------------------------------------------------------ pushmeldingen (toner/drum bijna op, papier op, storing, offline)
  /*
   * Eén melding per probleem:
   *  - een probleem wordt maar één keer gemeld, ook als het heen en weer springt
   *  - pas als het minstens 30 minuten opgelost is én de vorige melding 12 uur oud is, kan het opnieuw gemeld worden
   *  - toner en drum worden pas "vergeten" als er een nieuwe in zit (niveau boven 30%)
   *  - komen er meerdere problemen tegelijk bij, dan komt er één melding met alles erin
   */
  const REARM_GONE = 30 * 60e3, REARM_AGE = 12 * 3600e3;
  function alertState() {
    let a = store.read('printer-alerts', null);
    if (!a) { // overnemen wat al gemeld was, zodat er na de update niet meteen opnieuw iets komt
      const old = store.read('printer-warned', {}); const map = { toner5: 'toner', toner15: 'toner', drum10: 'drum', paper: 'paper', jam: 'jam', notoner: 'notoner', offline: 'offline' };
      a = { notified: {}, gone: {}, offlineSince: old.offlineSince || 0 };
      for (const [k, v] of Object.entries(old)) if (map[k] && typeof v === 'number') a.notified[map[k]] = Math.max(a.notified[map[k]] || 0, v);
    }
    a.notified = a.notified || {}; a.gone = a.gone || {};
    return a;
  }
  function watch(s) {
    if (!s.configured) return;
    const a = alertState(); const now = Date.now(); const before = JSON.stringify(a);
    const model = s.model ? s.model.replace(/\s*\(demo\)$/, '') : 'Printer';
    const problems = {}; // sleutel → { title, body, level }
    let known = true; // weten we nu iets over de printer? (offline: nee, behalve dat hij offline is)
    if (s.online) {
      a.offlineSince = 0;
      const f = s.flags || {};
      const toner = (s.supplies || []).find((x) => x.kind === 'toner'); const drum = (s.supplies || []).find((x) => x.kind === 'drum');
      if (f.jam) problems.jam = { title: 'Papierstoring', body: 'open de printer en haal het papier eruit', level: 'error' };
      if (f.doorOpen) problems.door = { title: 'Klep open', body: 'sluit de klep van de printer', level: 'warn' };
      if (f.noToner) problems.notoner = { title: 'Toner op', body: 'de printer kan niet meer afdrukken, plaats een nieuwe tonercassette', level: 'error' };
      else if (f.lowToner) problems.toner = { title: 'Toner bijna op', body: toner && toner.level != null ? `nog ${toner.level}%, leg een nieuwe tonercassette klaar` : 'leg een nieuwe tonercassette klaar', level: 'warn' };
      if (f.noPaper) problems.paper = { title: 'Papier op', body: 'leg papier in de lade', level: 'warn' };
      if (drum && drum.level != null && drum.level <= 10) problems.drum = { title: 'Drum bijna versleten', body: `nog ${drum.level}%, bestel een nieuwe beeldeenheid`, level: 'warn' };
      // nieuwe toner of drum geplaatst: meteen vergeten, zodat de volgende keer "bijna op" weer gemeld wordt
      if (toner && toner.level != null && toner.level > 30) { delete a.notified.toner; delete a.notified.notoner; delete a.gone.toner; delete a.gone.notoner; }
      if (drum && drum.level != null && drum.level > 30) { delete a.notified.drum; delete a.gone.drum; }
    } else {
      known = false;
      if (!a.offlineSince) a.offlineSince = now;
      const waiting = jobsList().some((j) => j.status === 'waiting' || j.status === 'printing');
      // uitzetten is geen probleem: enkel melden als er iets wacht om afgedrukt te worden en hij al 2 minuten weg is
      if (waiting && now - a.offlineSince > 2 * 60e3) problems.offline = { title: 'Printer offline', body: 'er staan opdrachten te wachten, maar de printer is niet bereikbaar. Staat hij aan?', level: 'warn' };
    }
    const fresh = [];
    for (const [k, p] of Object.entries(problems)) {
      delete a.gone[k];
      if (a.notified[k]) continue;
      a.notified[k] = now;
      fresh.push(p);
    }
    for (const k of Object.keys(a.notified)) {
      if (problems[k]) continue;
      if (!known && k !== 'offline') continue; // offline weten we niet of papier/toner opgelost is
      if (!a.gone[k]) a.gone[k] = now;
      if (now - a.gone[k] >= REARM_GONE && now - a.notified[k] >= REARM_AGE) { delete a.notified[k]; delete a.gone[k]; }
    }
    if (fresh.length) {
      const level = fresh.some((p) => p.level === 'error') ? 'error' : 'warn';
      const one = fresh.length === 1;
      const title = one ? fresh[0].title : `Printer: ${fresh.map((p) => p.title.toLowerCase()).join(' en ')}`;
      const body = one ? `${model}: ${fresh[0].body}` : `${model}:\n${fresh.map((p) => `• ${p.title}: ${p.body}`).join('\n')}`;
      ctx.notify.send('printer', { title, body, url: '/#/printer', inFeed: true, level, tag: 'printer-alert' }).catch(() => {});
    }
    if (JSON.stringify(a) !== before) store.write('printer-alerts', a);
  }
  setInterval(() => { if (cfg().ip) poll().catch(() => {}); }, 30000).unref();
  setTimeout(() => { if (cfg().ip) poll().catch(() => {}); }, 4000).unref();

  async function healthCheck() {
    const c = cfg(); if (!c.ip) return { state: 'off', text: 'Nog geen printer ingesteld' };
    const s = await poll(); const d = s.display;
    if (!DEMO && (await installed()) !== true) return { state: 'warn', text: 'Printerdienst (CUPS) niet geïnstalleerd of gestopt' };
    if (!s.online) return { state: 'warn', text: 'Printer offline (uit of niet bereikbaar)' };
    const toner = (s.supplies || []).find((x) => x.kind === 'toner'); const drum = (s.supplies || []).find((x) => x.kind === 'drum');
    if (['jam', 'notoner'].includes(d.key)) return { state: 'bad', text: d.label };
    if (['paper', 'door', 'stopped'].includes(d.key)) return { state: 'warn', text: d.label };
    if (toner && toner.level != null && toner.level <= 15) return { state: 'warn', text: `Toner bijna op (${toner.level}%)` };
    if (drum && drum.level != null && drum.level <= 10) return { state: 'warn', text: `Drum bijna versleten (${drum.level}%)` };
    return { state: 'ok', text: `${d.label}${toner && toner.level != null ? ` · toner ${toner.level}%` : ''}${drum && drum.level != null ? ` · drum ${drum.level}%` : ''}` };
  }

  // ------------------------------------------------------------ installeren en instellen
  const DRIVERS = {
    everywhere: 'Driverless (IPP Everywhere): CUPS vraagt alle mogelijkheden (recto-verso, laden, papier) rechtstreeks aan de printer. Geen driver nodig.',
    driverless: 'Driverless via AirPrint (cups-filters): geen driver nodig; de printer krijgt een rasterbeeld dat hij zelf begrijpt.',
    ps: 'Generieke PostScript-driver: de WorkCentre 3325 begrijpt PostScript 3 zelf, dus tekst blijft scherp en recto-verso en laden werken. Gekozen omdat de printer geen IPP Everywhere/AirPrint aanbiedt.',
    pcl: 'Generieke PCL 6-driver (pxlmono): betrouwbaar voor zwart-witlaserprinters. Gekozen omdat driverless en PostScript niet lukten.',
  };
  async function setupQueue(say = () => {}) {
    const c = cfg(); if (!c.ip) throw bad('Vul eerst het IP-adres van de printer in');
    say(`Printer zoeken op ${c.ip}…`);
    let p = null;
    if (DEMO) { await new Promise((r) => setTimeout(r, 700)); p = { 'printer-make-and-model': 'Xerox WorkCentre 3325 (demo)', 'document-format-supported': ['application/pdf', 'image/urf', 'application/postscript'] }; }
    else { try { p = await probeIpp(c.ip); } catch (e) { say(`  IPP antwoordt niet (${e.message}).`); } }
    const formats = p ? ipp.asList(p['document-format-supported']) : []; const feats = p ? ipp.asList(p['ipp-features-supported']) : [];
    if (p) say(`  Gevonden: ${p['printer-make-and-model'] || 'printer'} · formaten: ${formats.join(', ') || '?'}`);
    let order;
    if (feats.includes('ipp-everywhere') || formats.includes('image/pwg-raster')) order = ['everywhere', 'driverless', 'ps', 'pcl'];
    else if (formats.includes('image/urf')) order = ['driverless', 'ps', 'pcl'];
    else order = ['ps', 'pcl', 'driverless'];
    if (!p) { say('  De printer staat uit of is niet bereikbaar: ik stel een PostScript-wachtrij in (werkt ook als hij later aangaat).'); order = ['ps', 'pcl']; }
    say(`Volgorde om te proberen: ${order.join(' → ')}`);
    let driver = null;
    if (DEMO) { await new Promise((r) => setTimeout(r, 900)); driver = order[0]; say(`  (demo) wachtrij "${c.queue}" aangemaakt met ${driver}`); }
    else {
      const r = await execIn(['rp-setup', c.queue, c.ip, c.ippPath || '/ipp/print', ...order], { timeout: 3 * 60e3 });
      say(r.out.trim());
      driver = (r.out.match(/^DRIVER=(\w+)/m) || [])[1];
      if (r.code !== 0 || !driver) throw new Error('De wachtrij instellen lukte niet. Kijk de uitvoer hierboven na.');
    }
    saveCfg({ driver, driverNote: DRIVERS[driver] || '', setupAt: Date.now(), model: (p && p['printer-make-and-model']) || c.model || '' });
    queueCache.t = 0; say(`\nKlaar: ${DRIVERS[driver] || driver}`);
    poll().catch(() => {}); broadcast('printer', { setup: true });
    return { driver };
  }
  async function install(job, say) {
    if (DEMO) { for (const l of ['(demo) Printerdienst bouwen: CUPS, LibreOffice, poppler, libheif…', '(demo) Container serverpaneel-printer gestart', '(demo) CUPS draait']) { say(l); await new Promise((r) => setTimeout(r, 600)); } return setupQueue(say); }
    if (!CFG.panelDir || !fs.existsSync(path.join(CFG.panelDir, 'docker-compose.yml'))) throw new Error('De map van het paneel is niet gekend (PANEL_DIR). Draai op de server: bash install.sh');
    const envFile = path.join(CFG.panelDir, '.env');
    let envTxt = ''; try { envTxt = fs.readFileSync(envFile, 'utf8'); } catch { /* */ }
    if (!/^COMPOSE_PROFILES=.*printer/m.test(envTxt)) {
      if (/^COMPOSE_PROFILES=/m.test(envTxt)) envTxt = envTxt.replace(/^COMPOSE_PROFILES=(.*)$/m, (m, v) => `COMPOSE_PROFILES=${[v, 'printer'].filter(Boolean).join(',')}`);
      else envTxt += `${envTxt.endsWith('\n') ? '' : '\n'}# printerdienst (CUPS) mee starten\nCOMPOSE_PROFILES=printer\n`;
      fs.writeFileSync(envFile, envTxt, { mode: 0o600 }); say('COMPOSE_PROFILES=printer toegevoegd aan .env (zodat updates de printerdienst mee bijwerken).');
    }
    say('Printerdienst bouwen en starten. De eerste keer duurt dit 5 à 10 minuten (LibreOffice wordt gedownload)…');
    const r = await run('docker', ['compose', '--profile', 'printer', 'up', '-d', '--build', 'printer'], { cwd: CFG.panelDir, job, timeout: 30 * 60e3 });
    if (r.code !== 0) throw new Error('Bouwen of starten mislukt. Kijk de uitvoer hierboven na.');
    say('Wachten tot CUPS klaar is…');
    for (let i = 0; i < 30; i++) { const x = await execIn(['lpstat', '-r'], { timeout: 10000 }); if (/is running/.test(x.out)) break; await new Promise((res) => setTimeout(res, 1000)); }
    instCache.t = 0;
    return setupQueue(say);
  }

  // ------------------------------------------------------------ status voor de pagina
  async function status() {
    const c = cfg();
    if (!st.at || Date.now() - st.at > 20000) await poll().catch(() => {});
    const inst = c.ip ? await installed() : null;
    const q = c.ip && inst === true ? await queueInfo() : null;
    const list = jobsList();
    return {
      configured: !!c.ip, demo: DEMO, ip: c.ip, model: st.model || c.model || '', installed: inst, queue: q, driver: c.driver || '', driverNote: c.driverNote || '',
      online: !!st.online, state: st.display || display(st), supplies: st.supplies || [], trays: st.trays || [], reasons: st.reasons || [], pages: st.pages, flags: st.flags || {}, at: st.at, sources: { ipp: !!st.ipp, snmp: !!st.snmp },
      jobs: { active: list.filter((j) => !TERMINAL.has(j.status)).length }, keepMin: c.keepMin, maxMb: c.maxMb, webUrl: c.ip ? `http://${c.ip}` : '',
      options: { trays: (q && q.trays) || ['auto'], media: (q && q.media) || ['a4', 'a5', 'letter', 'legal'], sides: (q && q.sides) || SIDES, numberUp: NUP },
      task: busyJob ? { id: busyJob.id, title: busyJob.title } : null,
    };
  }
  const publicJob = (j) => { const d = getDoc(j.docId); return { ...j, canReprint: !!(d && !d.deleted && (fs.existsSync(path.join(docDir(d.id), 'doc.pdf')) || (DEMO && fs.existsSync(docDir(d.id))))) }; };

  // ------------------------------------------------------------ routes
  function routes(app) {
    const upload = multer({ dest: path.join(CFG.dataDir, 'tmp'), limits: { fileSize: (cfg().maxMb || 50) * 1024 * 1024, files: 10 } });
    const takeFiles = (req, res) => new Promise((resolve, reject) => upload.array('file', 10)(req, res, (e) => (e ? reject(e.code === 'LIMIT_FILE_SIZE' ? bad(`Bestand te groot (max ${cfg().maxMb || 50} MB)`, 413) : e) : resolve())));
    async function storeUploads(files) {
      const out = [];
      for (const f of files || []) {
        const name = Buffer.from(f.originalname || 'document', 'latin1').toString('utf8');
        const ext = (name.match(/\.([a-z0-9]{1,5})$/i) || [])[1]; const e = ext ? ext.toLowerCase() : '';
        if (!EXT_OK.test(e)) { fs.rmSync(f.path, { force: true }); throw bad(`"${name}" kan niet afgedrukt worden. Kies een PDF, foto (JPG, PNG, HEIC), Word, Excel, PowerPoint of tekstbestand.`); }
        out.push(await addDoc({ name, ext: e === 'jpeg' ? 'jpg' : e, size: f.size, write: async (dst) => { fs.renameSync(f.path, dst); } }));
      }
      return out;
    }
    app.get('/api/printer/status', wrap(async (req, res) => res.json(await status())));
    app.post('/api/printer/refresh', wrap(async (req, res) => { queueCache.t = 0; instCache.t = 0; await poll(); res.json(await status()); }));
    app.get('/api/printer/settings', (req, res) => { const c = cfg(); res.json({ ip: c.ip, adminUser: c.adminUser || '', hasPass: !!c.adminPassEnc, community: c.community, driver: c.driver || '', driverNote: c.driverNote || '', keepMin: c.keepMin, maxMb: c.maxMb, demo: DEMO }); });
    app.post('/api/printer/settings', wrap(async (req, res) => {
      const b = req.body || {}; const patch = {};
      if (b.ip !== undefined) { const ip = String(b.ip).trim(); if (ip && !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && !/^[a-z0-9.-]{1,120}$/i.test(ip)) throw bad('Ongeldig IP-adres (bv. 192.168.50.18)'); patch.ip = ip; if (ip !== cfg().ip) patch.ippPath = ''; }
      if (b.adminUser !== undefined) patch.adminUser = String(b.adminUser).trim().slice(0, 80);
      if (b.adminPass) patch.adminPassEnc = enc(String(b.adminPass).slice(0, 200));
      if (b.clearPass) patch.adminPassEnc = '';
      if (b.community !== undefined) patch.community = String(b.community).trim().slice(0, 60) || 'public';
      if (b.keepMin !== undefined) patch.keepMin = Math.max(0, Math.min(1440, Number(b.keepMin) || 0));
      const ipChanged = patch.ip !== undefined && patch.ip !== cfg().ip;
      saveCfg(patch); st = { at: 0 };
      poll().catch(() => {});
      let task = null;
      if (ipChanged && patch.ip && (DEMO || (await installed()) === true)) task = startTask('wachtrij instellen', (j, say) => setupQueue(say)).id;
      res.json({ ok: true, task });
    }));
    app.post('/api/printer/test', wrap(async (req, res) => {
      const ip = String((req.body && req.body.ip) || cfg().ip || '').trim(); if (!ip) throw bad('Vul een IP-adres in');
      if (DEMO) { await new Promise((r) => setTimeout(r, 600)); return res.json({ ok: true, model: 'Xerox WorkCentre 3325 (demo)', ipp: true, snmp: true, text: 'Verbonden via IPP en SNMP (nagebootst in de demo)' }); }
      const [i, s] = await Promise.allSettled([probeIpp(ip), probeSnmp(ip)]);
      const ok = i.status === 'fulfilled' || s.status === 'fulfilled';
      const model = (i.value && i.value['printer-make-and-model']) || (s.value && s.value.model) || '';
      res.json({ ok, model, ipp: i.status === 'fulfilled', snmp: s.status === 'fulfilled', formats: i.value ? ipp.asList(i.value['document-format-supported']) : [],
        text: ok ? `Verbonden${model ? ` met ${model}` : ''} via ${[i.status === 'fulfilled' && 'IPP', s.status === 'fulfilled' && 'SNMP'].filter(Boolean).join(' en ')}` : `Geen antwoord van ${ip}: ${(i.reason && i.reason.message) || ''}. Staat de printer aan en klopt het IP-adres?` });
    }));
    app.post('/api/printer/install', wrap(async (req, res) => { await ctx.requireStepUp(req, 'de printerdienst installeren'); res.json({ task: startTask('printerdienst installeren', install).id }); }));
    app.post('/api/printer/setup', wrap(async (req, res) => res.json({ task: startTask('wachtrij instellen', (j, say) => setupQueue(say)).id })));
    app.get('/api/printer/tasks/:id', (req, res) => { const j = jobs.get(req.params.id); if (!j) return res.status(404).json({ error: 'Onbekend' }); res.json(j); });

    // documenten
    app.post('/api/printer/docs', wrap(async (req, res) => { await takeFiles(req, res); if (!req.files || !req.files.length) throw bad('Geen bestand ontvangen'); res.json(await storeUploads(req.files)); }));
    app.post('/api/printer/docs/text', wrap(async (req, res) => {
      const title = String(req.body.title || 'Document').slice(0, 120); const html = String(req.body.html || '').slice(0, 400000);
      if (!html.trim()) throw bad('Niets om af te drukken');
      const full = textHtml(title.replace(/[<>&]/g, ''), html);
      res.json(await addDoc({ name: `${title}.html`, ext: 'html', size: Buffer.byteLength(full), write: async (dst) => fs.writeFileSync(dst, full) }));
    }));
    app.get('/api/printer/docs/:id', (req, res) => { const d = getDoc(req.params.id); if (!d || d.deleted) return res.status(404).json({ error: 'Document niet (meer) gevonden' }); res.json(d); });
    app.delete('/api/printer/docs/:id', (req, res) => { const d = getDoc(req.params.id); if (d && !jobsList().some((j) => j.docId === d.id && !TERMINAL.has(j.status))) removeDoc(d.id); res.json({ ok: true }); });
    app.get('/api/printer/docs/:id/page/:n', (req, res) => {
      const d = getDoc(req.params.id); if (!d || d.deleted || !/^[a-f0-9]{16}$/.test(d.id)) return res.status(404).end();
      res.setHeader('Cache-Control', 'private, max-age=600');
      if (d.preview === 'image') return res.sendFile(path.join(docDir(d.id), `bron.${d.ext}`));
      const f = path.join(docDir(d.id), `p-${Number(req.params.n) | 0}.png`); if (!fs.existsSync(f)) return res.status(404).end();
      res.type('png').sendFile(f);
    });
    app.get('/api/printer/docs/:id/file', (req, res) => {
      const d = getDoc(req.params.id); if (!d || d.deleted || !/^[a-f0-9]{16}$/.test(d.id)) return res.status(404).end();
      res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Cache-Control', 'private, no-store');
      const pdf = path.join(docDir(d.id), 'doc.pdf');
      if (fs.existsSync(pdf)) { res.setHeader('Content-Security-Policy', "frame-ancestors 'self'"); return res.type('pdf').sendFile(pdf); }
      const src = path.join(docDir(d.id), `bron.${d.ext}`); if (!fs.existsSync(src)) return res.status(404).end();
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
      if (d.ext === 'html') return res.type('html').send(fs.readFileSync(src, 'utf8'));
      if (d.ext === 'txt' || d.ext === 'md') return res.type('text/plain; charset=utf-8').send(fs.readFileSync(src, 'utf8'));
      res.status(404).end();
    });
    // afdrukken en wachtrij
    app.post('/api/printer/print', wrap(async (req, res) => {
      const d = getDoc(String(req.body.doc || '')); if (!d || d.deleted) throw bad('Kies eerst een bestand');
      if (d.status !== 'ready') throw bad(d.status === 'error' ? d.error : 'Het bestand wordt nog klaargemaakt');
      res.json(publicJob(await submit(d, req.body.options || {})));
    }));
    app.get('/api/printer/jobs', (req, res) => { const l = jobsList().slice().reverse(); res.json({ active: l.filter((j) => !TERMINAL.has(j.status)).map(publicJob), history: l.filter((j) => TERMINAL.has(j.status)).slice(0, 60).map(publicJob) }); });
    app.post('/api/printer/jobs/:id/cancel', wrap(async (req, res) => {
      const j = jobsList().find((x) => x.id === req.params.id); if (!j) throw bad('Onbekende opdracht', 404);
      if (TERMINAL.has(j.status)) return res.json({ ok: true });
      if (!DEMO && j.cupsId) { try { await ipp.request(queueUrl(), 'Cancel-Job', { operation: [['integer', 'job-id', j.cupsId], ['name', 'requesting-user-name', 'rawendpaneel']] }); } catch (e) { if (!(e.code === 'IPP' && e.status === 0x0406)) throw bad(`Annuleren lukte niet: ${e.message}`); } }
      patchJob(j.id, { status: 'canceled', doneAt: Date.now(), message: 'Geannuleerd' });
      if (DEMO && !jobsList().some((x) => x.status === 'printing')) { demo.state = 'idle'; const next = jobsList().find((x) => x.status === 'waiting'); if (next) demoRun(next); }
      broadcast('printer', { job: j.id }); res.json({ ok: true });
    }));
    app.post('/api/printer/jobs/:id/reprint', wrap(async (req, res) => {
      const j = jobsList().find((x) => x.id === req.params.id); if (!j) throw bad('Onbekende opdracht', 404);
      const d = getDoc(j.docId); if (!d || d.deleted) throw bad('Het bestand is al gewist na het afdrukken. Kies het opnieuw om nog eens af te drukken.');
      const opts = { ...j.opts, pages: j.opts.pages };
      res.json(publicJob(await submit(d, opts, { reprintOf: j.id })));
    }));
    app.post('/api/printer/testpage', wrap(async (req, res) => {
      if (DEMO) {
        const d = await addDoc({ name: 'Testpagina.html', ext: 'html', size: 900, write: async (dst) => fs.writeFileSync(dst, textHtml('Testpagina', '<h1>Testpagina</h1><p>Rawendpaneel → CUPS → printer werkt.</p>')) });
        await enqueueConvert(d.id).catch(() => {}); await new Promise((r) => setTimeout(r, 600));
        return res.json(publicJob(await submit(getDoc(d.id) || d, { copies: 1 })));
      }
      if ((await installed()) !== true) throw bad('De printerdienst draait niet');
      const r = await execIn(['lp', '-d', cfg().queue, '-t', 'Testpagina', '-U', 'rawendpaneel', '/usr/share/cups/data/testprint'], { timeout: 30000 });
      if (r.code !== 0) throw bad(`Testpagina lukte niet: ${r.out.trim().slice(0, 200)}`);
      const cupsId = Number((r.out.match(/-(\d+)\s/) || [])[1]) || null;
      const job = { id: crypto.randomBytes(6).toString('hex'), cupsId, docId: null, name: 'Testpagina', pages: 1, opts: { copies: 1, impressions: 1, sheets: 1, sides: 'one-sided', media: 'a4' }, status: 'waiting', at: Date.now() };
      store.update('print-jobs', [], (l) => { l.push(job); }); setTimeout(syncJobs, 1000); broadcast('printer', { job: job.id });
      res.json(job);
    }));
    app.post('/api/printer/restart', wrap(async (req, res) => {
      const what = req.body.what === 'service' ? 'service' : 'queue';
      if (DEMO) { demo.state = 'idle'; demo.paperOut = false; await new Promise((r) => setTimeout(r, 800)); return res.json({ ok: true, text: what === 'service' ? '(demo) Printerdienst herstart' : '(demo) Wachtrij draait weer' }); }
      if (what === 'service') { const r = await run('docker', ['restart', CONTAINER], { quiet: true, timeout: 60000 }); if (r.code !== 0) throw bad(`Herstarten lukte niet: ${r.out.slice(-200)}`); instCache.t = 0; queueCache.t = 0; return res.json({ ok: true, text: 'Printerdienst herstart' }); }
      const r = await execIn(['sh', '-c', `cupsenable ${cfg().queue} && cupsaccept ${cfg().queue}`], { timeout: 20000 });
      if (r.code !== 0) throw bad(`Lukte niet: ${r.out.trim().slice(0, 200)}`);
      queueCache.t = 0; syncJobs(); res.json({ ok: true, text: 'Wachtrij draait weer' });
    }));
    // delen vanaf de gsm (share target) als de service worker nog niet actief was
    app.post('/share-target', async (req, res) => {
      if (!ctx.sessionOf(req)) return res.redirect(303, '/');
      try { await takeFiles(req, res); const ds = await storeUploads(req.files || []); res.redirect(303, `/#/printer?docs=${ds.map((d) => d.id).join(',')}`); }
      catch (e) { res.redirect(303, `/#/printer?fout=${encodeURIComponent(e.message.slice(0, 160))}`); }
    });
  }
  // een bestand van elders in het paneel (bv. Delen) klaarzetten om af te drukken; het origineel blijft staan
  async function importFile(src, name) {
    const ext = ((String(name).match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '').toLowerCase();
    if (!EXT_OK.test(ext)) throw bad(`"${name}" kan niet afgedrukt worden. Kies een PDF, foto, Word, Excel, PowerPoint of tekstbestand.`);
    if (!fs.existsSync(src)) throw bad('Het bestand is niet meer beschikbaar');
    return addDoc({ name, ext: ext === 'jpeg' ? 'jpg' : ext, size: fs.statSync(src).size, write: async (dst) => fs.promises.copyFile(src, dst) });
  }
  return { routes, status, healthCheck, poll, importFile };
};
