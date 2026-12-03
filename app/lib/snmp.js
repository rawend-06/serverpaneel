'use strict';
/*
 * Klein SNMP-programma (v2c, enkel lezen) zonder extra pakketten.
 * Voor de printer: toner en drum (Printer-MIB), de paginateller en foutmeldingen (papier op, storing, klep open).
 */
const dgram = require('dgram');

function len(n) { if (n < 128) return Buffer.from([n]); const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; } return Buffer.from([0x80 | b.length, ...b]); }
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
function int(n) { const b = []; let v = n; do { b.unshift(v & 0xff); v >>= 8; } while (v !== 0 && v !== -1); if ((n >= 0 && b[0] & 0x80) || (n < 0 && !(b[0] & 0x80))) b.unshift(n < 0 ? 0xff : 0); return tlv(0x02, Buffer.from(b)); }
function oid(s) {
  const p = s.split('.').filter(Boolean).map(Number); const out = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) { const b = [n & 0x7f]; let v = n >> 7; while (v > 0) { b.unshift((v & 0x7f) | 0x80); v >>= 7; } out.push(...b); }
  return tlv(0x06, Buffer.from(out));
}
function parse(buf, off = 0) {
  const tag = buf[off]; let l = buf[off + 1], p = off + 2;
  if (l & 0x80) { const n = l & 0x7f; l = 0; for (let i = 0; i < n; i++) l = (l << 8) | buf[p + i]; p += n; }
  return { tag, start: p, end: p + l, value: buf.slice(p, p + l) };
}
function children(node, buf) { const out = []; let o = node.start; while (o < node.end) { const c = parse(buf, o); out.push(c); o = c.end; } return out; }
function decOid(b) { const out = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0; for (let i = 1; i < b.length; i++) { v = (v << 7) | (b[i] & 0x7f); if (!(b[i] & 0x80)) { out.push(v); v = 0; } } return out.join('.'); }
function value(node) {
  switch (node.tag) {
    case 0x02: { let v = 0; for (const x of node.value) v = v * 256 + x; if (node.value[0] & 0x80) v -= 256 ** node.value.length; return v; }
    case 0x41: case 0x42: case 0x43: case 0x46: { let v = 0; for (const x of node.value) v = v * 256 + x; return v; }
    case 0x04: return node.value;
    case 0x06: return decOid(node.value);
    case 0x05: case 0x80: case 0x81: case 0x82: return null;
    default: return node.value;
  }
}
function request(host, community, pduTag, oids, { timeout = 1500, port = 161 } = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 0x7fffffff);
    const vbs = tlv(0x30, Buffer.concat(oids.map((o) => tlv(0x30, Buffer.concat([oid(o), Buffer.from([0x05, 0x00])])))));
    const pdu = tlv(pduTag, Buffer.concat([int(id), int(0), int(0), vbs]));
    const msg = tlv(0x30, Buffer.concat([int(1), tlv(0x04, Buffer.from(community || 'public')), pdu]));
    const s = dgram.createSocket('udp4'); let done = false;
    const fin = (e, v) => { if (done) return; done = true; clearTimeout(t); try { s.close(); } catch { /* */ } if (e) reject(e); else resolve(v); };
    const t = setTimeout(() => fin(Object.assign(new Error('SNMP: geen antwoord'), { code: 'TIMEOUT' })), timeout);
    s.on('error', (e) => fin(e));
    s.on('message', (m) => {
      try {
        const top = parse(m); const [, , p] = children(top, m); const [, errSt, , list] = children(p, m);
        if (value(errSt) !== 0) return fin(null, []);
        fin(null, children(list, m).map((vb) => { const [o, v] = children(vb, m); return { oid: value(o), value: value(v), type: v.tag }; }));
      } catch (e) { fin(e); }
    });
    s.send(msg, port, host, (e) => { if (e) fin(e); });
  });
}
const get = (host, community, oids, o) => request(host, community, 0xa0, oids, o);
async function walk(host, community, base, { max = 64, ...o } = {}) {
  const out = []; let cur = base;
  for (let i = 0; i < max; i++) {
    const [vb] = await request(host, community, 0xa1, [cur], o);
    if (!vb || !vb.oid.startsWith(`${base}.`) || vb.type >= 0x80) break;
    out.push(vb); cur = vb.oid;
  }
  return out;
}
module.exports = { get, walk };
