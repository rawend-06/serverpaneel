/* Kleine grafiekbibliotheek (SVG, geen externe code).
   - vloeiende lijnen (zonder overschieten) met een zacht kleurverloop eronder
   - vaste kleur per soort meting; boven de waarschuwingsgrens wordt de lijn oranje, boven de alarmgrens rood
   - leesbare assen met eenheid, subtiel raster, tijden als 14:30 en datums als 14/10
   - muis, aanraken en vegen (gsm) tonen de exacte waarde en het tijdstip; pijltjestoetsen gaan door de tijd */
const NS = 'http://www.w3.org/2000/svg';
const mk = (tag, attrs = {}, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (parent) parent.appendChild(e); return e; };
const pad = (n) => String(n).padStart(2, '0');
const DSH = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
const hhmm = (t, sec) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? `:${pad(d.getSeconds())}` : ''}`; };
const ddmm = (t) => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
let uid = 0;

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
// lijn opdelen in stukken zonder lege waarden
function segments(t, vals, x, y) {
  const segs = []; let cur = [];
  vals.forEach((v, i) => { if (v == null || Number.isNaN(v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(t[i]), y(v)]); });
  if (cur.length) segs.push(cur);
  return segs;
}
// vloeiende curve door de punten zonder over- of onderschieten (monotone kubische interpolatie)
function smooth(pts) {
  const n = pts.length;
  if (n < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const dx = [], m = [], tg = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  tg[0] = m[0]; tg[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) tg[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { tg[i] = 0; tg[i + 1] = 0; continue; }
    const a = tg[i] / m[i], b = tg[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); tg[i] = k * a * m[i]; tg[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + tg[i] * h).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - tg[i + 1] * h).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}
// tijdstippen op de x-as op mooie plekken (elke minuut, kwartier, uur, dag…)
const STEPS = [60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3, 7200e3, 10800e3, 14400e3, 21600e3, 43200e3, 864e5];
function timeTicks(t0, t1, maxTicks) {
  const span = t1 - t0; const step = STEPS.find((s) => span / s <= maxTicks) || 864e5 * Math.ceil(span / 864e5 / maxTicks);
  const out = [];
  const tz = new Date(t0).getTimezoneOffset() * 60e3;
  let first = step >= 864e5 ? new Date(new Date(t0).setHours(24, 0, 0, 0)).getTime() : Math.ceil((t0 - tz) / step) * step + tz;
  for (let v = first; v <= t1; v += step) out.push(v);
  return { ticks: out, step };
}

/**
 * line(el, { t:[ms], series:[{ name, values, color }], fmt(v, tick), yMax?, minMax?, height?, thresholds?:{warn,bad}, seconds?, label? })
 */
function line(el, o) {
  const W = Math.max(240, Math.round(el.clientWidth || 0)), H = o.height || 190;
  const P = { l: 46, r: 10, t: 10, b: 24 };
  let t = o.t || [];
  // meer punten dan pixels? dan gemiddelden per groepje (sneller, en je ziet exact hetzelfde)
  const maxPts = Math.max(60, Math.floor((W - P.l - P.r) / 2));
  let series = o.series.map((s) => ({ ...s, values: s.values || [] }));
  if (t.length > maxPts) {
    const size = Math.ceil(t.length / maxPts), nt = [];
    const ns = series.map((sr) => ({ ...sr, values: [] }));
    for (let i = 0; i < t.length; i += size) {
      nt.push(t[Math.min(t.length - 1, i + size - 1)]);
      series.forEach((sr, k) => { const v = sr.values.slice(i, i + size).filter((x) => x != null); ns[k].values.push(v.length ? v.reduce((a, b) => a + b, 0) / v.length : null); });
    }
    t = nt; series = ns;
  }
  el.classList.add('chart'); el.tabIndex = 0;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', o.label || series.map((s) => s.name).join(', '));
  el.textContent = '';
  if (t.length < 2) { const e = document.createElement('div'); e.className = 'chart-empty'; e.textContent = 'Nog te weinig metingen – even geduld…'; e.style.minHeight = `${H}px`; el.appendChild(e); return; }
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const top = Math.max(...all, o.minMax || 0) * 1.12;
  let yMax = o.yMax;
  if (!yMax && o.bytes) { const k = top > 0 ? Math.floor(Math.log(top) / Math.log(1024)) : 0; const u = 1024 ** Math.max(0, k); yMax = niceMax(top / u) * u; }
  if (!yMax) yMax = niceMax(top);
  const t0 = t[0], t1 = t[t.length - 1];
  const x = (v) => P.l + ((v - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - Math.min(v, yMax) / yMax) * (H - P.t - P.b);
  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart-svg' }, el);
  const defs = mk('defs', {}, svg);
  const id = `ch${++uid}`;
  // raster + y-labels (met eenheid)
  const g = mk('g', { class: 'grid' }, svg);
  for (let i = 0; i <= 4; i++) {
    const v = (yMax / 4) * i, yy = y(v);
    mk('line', { x1: P.l, x2: W - P.r, y1: yy, y2: yy, class: i === 0 ? 'base' : 'hair' }, g);
    const lab = mk('text', { x: P.l - 8, y: yy + 3.5, class: 'tick', 'text-anchor': 'end' }, g); lab.textContent = o.fmt(v, true);
  }
  // x-labels op mooie tijdstippen
  const { ticks, step } = timeTicks(t0, t1, Math.max(2, Math.floor((W - P.l - P.r) / 84)));
  for (const tt of ticks) {
    const xx = x(tt); if (xx < P.l + 12 || xx > W - P.r - 12) continue;
    const lab = mk('text', { x: xx, y: H - 6, class: 'tick', 'text-anchor': 'middle' }, g);
    lab.textContent = step >= 864e5 ? `${DSH[new Date(tt).getDay()]} ${ddmm(tt)}` : hhmm(tt);
  }
  // waarschuwingsgrenzen
  const th = o.thresholds;
  if (th && th.warn != null && th.warn < yMax) mk('line', { x1: P.l, x2: W - P.r, y1: y(th.warn), y2: y(th.warn), class: 'thr', style: 'stroke:var(--warn)' }, svg);
  // reeksen
  series.forEach((s, k) => {
    const col = s.color || 'var(--p)';
    // kleurverloop onder de lijn
    const fill = mk('linearGradient', { id: `${id}f${k}`, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    mk('stop', { offset: '0', style: `stop-color:${col};stop-opacity:${series.length > 1 ? 0.16 : 0.26}` }, fill);
    mk('stop', { offset: '1', style: `stop-color:${col};stop-opacity:0` }, fill);
    // lijnkleur: boven de grenzen oranje/rood
    let stroke = col;
    if (th && (th.warn != null || th.bad != null)) {
      const lg = mk('linearGradient', { id: `${id}s${k}`, gradientUnits: 'userSpaceOnUse', x1: 0, y1: P.t, x2: 0, y2: H - P.b }, defs);
      const off = (v) => Math.max(0, Math.min(1, (y(v) - P.t) / (H - P.t - P.b))).toFixed(4);
      const stops = [];
      if (th.bad != null && th.bad < yMax) stops.push(['0', 'var(--bad)'], [off(th.bad), 'var(--bad)']);
      if (th.warn != null && th.warn < yMax) stops.push([stops.length ? off(th.bad) : '0', 'var(--warn)'], [off(th.warn), 'var(--warn)']);
      stops.push([stops.length ? off(th.warn != null && th.warn < yMax ? th.warn : th.bad) : '0', col], ['1', col]);
      for (const [o2, c] of stops) mk('stop', { offset: o2, style: `stop-color:${c}` }, lg);
      stroke = `url(#${id}s${k})`;
    }
    const segs = segments(t, s.values, x, y);
    for (const seg of segs) {
      if (seg.length < 2) continue;
      const d = smooth(seg);
      mk('path', { d: `${d}L${seg[seg.length - 1][0].toFixed(1)},${y(0).toFixed(1)}L${seg[0][0].toFixed(1)},${y(0).toFixed(1)}Z`, fill: `url(#${id}f${k})`, stroke: 'none' }, svg);
      mk('path', { d, class: 'stroke', style: `stroke:${stroke.startsWith('url') ? '' : stroke}`, ...(stroke.startsWith('url') ? { stroke } : {}) }, svg);
    }
  });
  // hover-laag
  const cross = mk('line', { y1: P.t, y2: H - P.b, class: 'cross', visibility: 'hidden' }, svg);
  const dots = series.map((s) => mk('circle', { r: 4.5, class: 'dot', style: `fill:${s.color || 'var(--p)'}`, visibility: 'hidden' }, svg));
  const tip = document.createElement('div'); tip.className = 'chart-tip hidden'; el.appendChild(tip);
  const hit = mk('rect', { x: P.l, y: 0, width: W - P.l - P.r, height: H, fill: 'transparent' }, svg);
  let idx = -1;
  const nearest = (px) => {
    const tv = t0 + ((px - P.l) / (W - P.l - P.r)) * (t1 - t0);
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] < tv) lo = mid; else hi = mid; }
    return Math.abs(t[lo] - tv) < Math.abs(t[hi] - tv) ? lo : hi;
  };
  const when = (tt) => `${sameDay(tt, Date.now()) ? 'vandaag' : `${DSH[new Date(tt).getDay()]} ${ddmm(tt)}`} ${hhmm(tt, o.seconds)}`;
  const show = (i) => {
    idx = Math.max(0, Math.min(t.length - 1, i)); const cx = x(t[idx]);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    tip.textContent = '';
    const head = document.createElement('div'); head.className = 'tip-time'; head.textContent = when(t[idx]); tip.appendChild(head);
    series.forEach((s, k) => {
      const v = s.values[idx];
      if (v == null) dots[k].setAttribute('visibility', 'hidden'); else { dots[k].setAttribute('cx', cx); dots[k].setAttribute('cy', y(v)); dots[k].setAttribute('visibility', 'visible'); }
      const row = document.createElement('div'); row.className = 'tip-row';
      const key = document.createElement('span'); key.className = 'tip-key'; key.style.setProperty('--c', s.color || 'var(--p)');
      const val = document.createElement('b'); val.textContent = v == null ? '–' : o.fmt(v);
      row.append(key, val);
      if (series.length > 1) { const nm = document.createElement('span'); nm.className = 'tip-name'; nm.textContent = s.name; row.append(nm); }
      tip.appendChild(row);
    });
    tip.classList.remove('hidden');
    const sx = el.clientWidth / W || 1;
    const tw = tip.offsetWidth; let left = cx * sx + 12; if (left + tw > el.clientWidth - 4) left = cx * sx - tw - 12;
    tip.style.left = `${Math.max(4, left)}px`; tip.style.top = `${P.t + 2}px`;
    el._hoverT = t[idx];
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.classList.add('hidden'); idx = -1; el._hoverT = null; };
  const at = (e) => { const r = svg.getBoundingClientRect(); show(nearest(((e.clientX - r.left) / r.width) * W)); };
  hit.addEventListener('pointermove', at);
  hit.addEventListener('pointerdown', at);
  hit.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  hit.style.touchAction = 'pan-y'; // verticaal scrollen blijft werken, horizontaal vegen gaat door de tijd
  if (!el._outside) { el._outside = true; document.addEventListener('pointerdown', (e) => { if (!el.contains(e.target) && el._hide) el._hide(); }, { passive: true }); }
  el._hide = hide;
  el.onfocus = () => show(t.length - 1);
  el.onblur = hide;
  el.onkeydown = (e) => { if (e.key === 'ArrowLeft') { show((idx < 0 ? t.length - 1 : idx) - 1); e.preventDefault(); } if (e.key === 'ArrowRight') { show((idx < 0 ? t.length - 1 : idx) + 1); e.preventDefault(); } if (e.key === 'Escape') hide(); };
  // hover behouden bij verversen
  if (o.keepHoverT) { const i = t.findIndex((v) => v >= o.keepHoverT); if (i >= 0) show(i); }
}

// sparkline: enkel de vorm van de laatste tijd, zonder assen
function spark(el, values, color, yMax, H0) {
  const W = Math.max(80, el.clientWidth), H = H0 || 34;
  el.textContent = '';
  const v = values.filter((x) => x != null); if (v.length < 2) return;
  const max = yMax || Math.max(...v) * 1.15 || 1;
  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'spark', 'aria-hidden': 'true' }, el);
  const id = `sp${++uid}`;
  const gr = mk('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, mk('defs', {}, svg));
  mk('stop', { offset: '0', style: `stop-color:${color};stop-opacity:.28` }, gr); mk('stop', { offset: '1', style: `stop-color:${color};stop-opacity:0` }, gr);
  const pts = v.map((val, i) => [(i / (v.length - 1)) * (W - 5) + 1, H - 3 - (Math.min(val, max) / max) * (H - 8)]);
  const d = smooth(pts);
  mk('path', { d: `${d}L${pts[pts.length - 1][0]},${H}L${pts[0][0]},${H}Z`, fill: `url(#${id})` }, svg);
  mk('path', { d, fill: 'none', style: `stroke:${color};stroke-width:2;stroke-linejoin:round;stroke-linecap:round` }, svg);
  const last = pts[pts.length - 1]; mk('circle', { cx: last[0], cy: last[1], r: 3, style: `fill:${color};stroke:var(--card);stroke-width:2` }, svg);
}
export { line, spark, niceMax, smooth };
