'use strict';
/*
 * Klein IPP-programma (Internet Printing Protocol, RFC 8010/8011) zonder extra pakketten.
 * Gebruikt om af te drukken via CUPS en om de status, toner en drum rechtstreeks aan de printer te vragen.
 */
const http = require('http');

const GROUP = { operation: 0x01, job: 0x02, end: 0x03, printer: 0x04, unsupported: 0x05 };
const GROUP_NAME = { 1: 'operation', 2: 'job', 4: 'printer', 5: 'unsupported' };
const VT = { integer: 0x21, boolean: 0x22, enum: 0x23, octetString: 0x30, dateTime: 0x31, resolution: 0x32, rangeOfInteger: 0x33, begCollection: 0x34, textWithLanguage: 0x35, nameWithLanguage: 0x36, endCollection: 0x37, text: 0x41, name: 0x42, keyword: 0x44, uri: 0x45, uriScheme: 0x46, charset: 0x47, naturalLanguage: 0x48, mimeMediaType: 0x49, memberAttrName: 0x4a };
const OP = { 'Print-Job': 0x0002, 'Validate-Job': 0x0004, 'Cancel-Job': 0x0008, 'Get-Job-Attributes': 0x0009, 'Get-Jobs': 0x000a, 'Get-Printer-Attributes': 0x000b, 'Pause-Printer': 0x0010, 'Resume-Printer': 0x0011, 'Purge-Jobs': 0x0012, 'Restart-Job': 0x000e };
const JOB_STATE = { 3: 'pending', 4: 'held', 5: 'processing', 6: 'stopped', 7: 'canceled', 8: 'aborted', 9: 'completed' };
const PRINTER_STATE = { 3: 'idle', 4: 'processing', 5: 'stopped' };

function encValue(type, v) {
  switch (type) {
    case 'integer': case 'enum': { const b = Buffer.alloc(4); b.writeInt32BE(Number(v) | 0); return b; }
    case 'boolean': return Buffer.from([v ? 1 : 0]);
    case 'rangeOfInteger': { const b = Buffer.alloc(8); b.writeInt32BE(v[0] | 0, 0); b.writeInt32BE(v[1] | 0, 4); return b; }
    default: return Buffer.from(String(v), 'utf8');
  }
}
function attr(type, name, values) {
  const vals = Array.isArray(values) && type !== 'rangeOfInteger' ? values : type === 'rangeOfInteger' && Array.isArray(values[0]) ? values : [values];
  const parts = [];
  vals.forEach((v, i) => {
    const nm = Buffer.from(i === 0 ? name : '', 'utf8'); const val = encValue(type, v);
    const h = Buffer.alloc(1 + 2 + nm.length + 2);
    h.writeUInt8(VT[type], 0); h.writeUInt16BE(nm.length, 1); nm.copy(h, 3); h.writeUInt16BE(val.length, 3 + nm.length);
    parts.push(h, val);
  });
  return Buffer.concat(parts);
}
/** groups: { operation: [[type, name, value], ...], job: [...] } */
function encode(operation, requestId, groups) {
  const head = Buffer.alloc(8); head.writeUInt8(2, 0); head.writeUInt8(0, 1); head.writeUInt16BE(OP[operation] || operation, 2); head.writeUInt32BE(requestId, 4);
  const parts = [head];
  for (const g of ['operation', 'job', 'printer']) {
    if (!groups[g] || !groups[g].length) continue;
    parts.push(Buffer.from([GROUP[g]]));
    for (const [type, name, value] of groups[g]) if (value !== undefined && value !== null && value !== '') parts.push(attr(type, name, value));
  }
  parts.push(Buffer.from([GROUP.end]));
  return Buffer.concat(parts);
}
function decValue(tag, buf) {
  switch (tag) {
    case VT.integer: case VT.enum: return buf.length >= 4 ? buf.readInt32BE(0) : 0;
    case VT.boolean: return !!buf[0];
    case VT.rangeOfInteger: return [buf.readInt32BE(0), buf.readInt32BE(4)];
    case VT.resolution: return [buf.readInt32BE(0), buf.readInt32BE(4), buf[8]];
    case VT.dateTime: return buf.length >= 8 ? new Date(Date.UTC(buf.readUInt16BE(0), buf[2] - 1, buf[3], buf[4], buf[5], buf[6])).getTime() : null;
    case VT.textWithLanguage: case VT.nameWithLanguage: { const l = buf.readUInt16BE(0); const tl = buf.readUInt16BE(2 + l); return buf.slice(4 + l, 4 + l + tl).toString('utf8'); }
    case 0x10: case 0x12: case 0x13: return null; // unsupported / unknown / no-value
    default: return buf.toString('utf8');
  }
}
function decode(buf) {
  const res = { version: `${buf[0]}.${buf[1]}`, status: buf.readUInt16BE(2), requestId: buf.readUInt32BE(4), operation: {}, printer: {}, jobs: [], unsupported: {} };
  let off = 8, group = null, lastName = null;
  const stack = []; // collecties
  const put = (obj, name, v) => { if (name in obj) { if (!Array.isArray(obj[name]) || obj[`__multi_${name}`] !== true) { obj[name] = [obj[name]]; Object.defineProperty(obj, `__multi_${name}`, { value: true, enumerable: false }); } obj[name].push(v); } else obj[name] = v; };
  while (off < buf.length) {
    const tag = buf[off++];
    if (tag === GROUP.end) break;
    if (tag < 0x10) { const n = GROUP_NAME[tag] || 'other'; if (n === 'job') { group = {}; res.jobs.push(group); } else { group = res[n] || (res[n] = {}); } lastName = null; continue; }
    const nl = buf.readUInt16BE(off); off += 2; const name = buf.slice(off, off + nl).toString('utf8'); off += nl;
    const vl = buf.readUInt16BE(off); off += 2; const vbuf = buf.slice(off, off + vl); off += vl;
    if (tag === VT.begCollection) { if (name && !stack.length) lastName = name; stack.push({ obj: {}, name: name || lastName, member: null }); continue; }
    if (tag === VT.endCollection) { const done = stack.pop(); const tgt = stack.length ? stack[stack.length - 1] : null; if (tgt) put(tgt.obj, tgt.member || done.name, done.obj); else put(group, done.name, done.obj); continue; }
    if (tag === VT.memberAttrName) { stack[stack.length - 1].member = vbuf.toString('utf8'); continue; }
    const v = decValue(tag, vbuf);
    if (stack.length) { const cur = stack[stack.length - 1]; put(cur.obj, cur.member || name, v); continue; }
    if (name) { lastName = name; group[name] = v; } else if (lastName) { if (!Array.isArray(group[lastName])) group[lastName] = [group[lastName]]; group[lastName].push(v); }
  }
  return res;
}
const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

let reqId = 1;
/**
 * request(url, operation, { operation:[], job:[] }, { data, timeout, auth: {user, pass} })
 * url: http://host:631/printers/xerox of ipp://host/ipp/print
 */
function request(url, operation, groups, { data = null, timeout = 8000, auth = null } = {}) {
  const u = new URL(url.replace(/^ipp:/, 'http:').replace(/^ipps:/, 'https:'));
  if (!u.port) u.port = '631';
  const printerUri = url.startsWith('ipp') ? url : `ipp://${u.hostname}:${u.port}${u.pathname}`;
  const g = { ...groups, operation: [['charset', 'attributes-charset', 'utf-8'], ['naturalLanguage', 'attributes-natural-language', 'nl'], ...(groups.noPrinterUri ? [] : [['uri', 'printer-uri', printerUri]]), ...(groups.operation || [])] };
  const body = encode(operation, reqId++ % 0x7fffffff || 1, g);
  const send = (withAuth) => new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/ipp', 'Content-Length': body.length + (data ? data.length : 0) };
    if (withAuth && auth && auth.user) headers.Authorization = `Basic ${Buffer.from(`${auth.user}:${auth.pass || ''}`).toString('base64')}`;
    const r = http.request({ host: u.hostname, port: Number(u.port), path: u.pathname || '/', method: 'POST', headers, timeout }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode === 401) { const e = new Error('De printer vraagt een login'); e.code = 'AUTH'; return reject(e); }
        if (res.statusCode >= 400) { const e = new Error(`HTTP ${res.statusCode}`); e.code = 'HTTP'; e.httpStatus = res.statusCode; return reject(e); }
        try { const d = decode(Buffer.concat(chunks)); if (d.status >= 0x0400) { const e = new Error(ippError(d)); e.code = 'IPP'; e.status = d.status; e.res = d; return reject(e); } resolve(d); } catch (e) { reject(new Error(`Onverwacht antwoord: ${e.message}`)); }
      });
    });
    r.on('timeout', () => { r.destroy(); const e = new Error('Geen antwoord (time-out)'); e.code = 'TIMEOUT'; reject(e); });
    r.on('error', (e) => { const x = new Error(e.code === 'ECONNREFUSED' ? 'Verbinding geweigerd' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'Niet bereikbaar op het netwerk' : e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' ? 'Naam niet gevonden' : e.message); x.code = e.code; reject(x); });
    r.write(body); if (data) r.write(data); r.end();
  });
  return send(false).catch((e) => { if (e.code === 'AUTH' && auth && auth.user) return send(true); throw e; });
}
function ippError(d) {
  const msg = d.operation && d.operation['status-message'];
  const names = { 0x0400: 'ongeldig verzoek', 0x0401: 'niet toegestaan', 0x0402: 'login nodig', 0x0403: 'geen toestemming', 0x0404: 'niet mogelijk', 0x0405: 'time-out', 0x0406: 'niet gevonden', 0x0407: 'niet meer beschikbaar', 0x040a: 'bestandsformaat niet ondersteund', 0x040b: 'kenmerk of waarde niet ondersteund', 0x0500: 'interne fout in de printer', 0x0501: 'bewerking niet ondersteund', 0x0506: 'printer is bezig', 0x0507: 'opdracht geannuleerd' };
  return `${names[d.status] || `IPP-fout 0x${d.status.toString(16)}`}${msg ? ` (${msg})` : ''}`;
}
module.exports = { request, encode, decode, asList, JOB_STATE, PRINTER_STATE };
