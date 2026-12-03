/* Printer: afdrukken vanaf je gsm en laptop (ook buiten thuis) via CUPS op je server.
   Bestand kiezen of slepen → voorbeeld → opties → Afdrukken. Wachtrij, geschiedenis, live status, toner en drum, onderhoud. */
import { $, $$, esc, icon, api, toast, fail, confirmSheet, ago, hm, dayLabel, fmtBytes, debounce, emptyState, skel, errorBox, countUp, removeAnimated, stepUp, isMobile, bus } from '../core.js';
import * as Live from '../live.js';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.tif,.tiff,.bmp,.doc,.docx,.odt,.rtf,.xls,.xlsx,.ods,.csv,.ppt,.pptx,.odp,.txt,.md,application/pdf,image/*';
const SIDES = { 'one-sided': 'Enkelzijdig', 'two-sided-long-edge': 'Recto-verso (lange kant)', 'two-sided-short-edge': 'Recto-verso (korte kant)' };
const MEDIA = { a4: 'A4 (standaard)', a5: 'A5', letter: 'Letter', legal: 'Legal' };
const TRAY = (t) => ({ auto: 'Automatisch', 'tray-1': 'Lade 1', 'tray-2': 'Lade 2', manual: 'Handinvoer', 'by-pass-tray': 'Handinvoer', main: 'Hoofdlade', bypass: 'Handinvoer' }[t] || t.replace(/^tray-/, 'Lade ').replace(/-/g, ' '));
const JOBST = { waiting: ['Wacht', 'p'], printing: ['Bezig', 'busy'], held: ['Vastgehouden', 'warn'], stopped: ['Gestopt', 'warn'], done: ['Afgedrukt', 'ok'], canceled: ['Geannuleerd', ''], error: ['Mislukt', 'bad'] };
const when = (t) => (Date.now() - t < 86400e3 && new Date(t).getDate() === new Date().getDate() ? `vandaag ${hm(t)}` : `${dayLabel(t)} ${hm(t)}`);

export default async function printerPage(root, ctx) {
  ctx.layout('desk', 'pr');
  let st = null, jobs = { active: [], history: [] }, docs = [], cur = null, opts = defaults(), alive = true;
  const timers = [], unsubs = [];
  function defaults() { return { copies: 1, pages: '', sides: 'one-sided', orientation: 'auto', media: 'a4', numberUp: 1, tray: 'auto' }; }
  root.innerHTML = `<div class="pr-page fill">
    <div class="top"><a class="iconbtn back" href="#/meer" aria-label="Terug">${icon('left')}</a><div class="ib hero">${icon('printer')}</div><div class="grow ellipsis"><h1>Printer</h1><p data-sub class="ellipsis">&nbsp;</p></div>
      <div class="actions"><a class="btn desk-only" data-web target="_blank" rel="noopener" hidden>${icon('ext', 'sm')}Webpagina printer</a><a class="btn icon keep" href="#/instellingen/printer" aria-label="Printerinstellingen" title="Printerinstellingen">${icon('sliders', 'sm')}</a></div></div>
    <div data-banner></div>
    <div class="pr-grid fill">
      <div class="pr-col"><section class="card flex pr-doc" data-print style="flex:1;min-height:0">${skel(3)}</section></div>
      <div class="pr-col scroll">
        <section class="card" data-status>${skel(3)}</section>
        <section class="card" data-queue><div class="card-head"><h3>${icon('list')}Wachtrij</h3><span class="small faint" data-qcount></span></div><div data-qlist>${skel(2)}</div></section>
        <section class="card" data-hist><div class="card-head"><h3>${icon('clock')}Geschiedenis</h3><span class="small faint" data-hcount></span></div><div data-hlist class="jobs">${skel(3)}</div></section>
      </div>
    </div></div>`;
  ctx.setFab(() => pick(), { iconName: 'upload', hide: false });

  // ---------------------------------------------------------------- status
  async function loadStatus() {
    try { st = await api('GET', '/api/printer/status'); } catch (e) { $('[data-status]', root).innerHTML = errorBox('Printerstatus niet beschikbaar', e.message, 'data-retry'); return; }
    if (!alive) return;
    drawStatus(); drawPrint(); drawBanner();
  }
  function drawBanner() {
    const el = $('[data-banner]', root);
    if (!st.configured) { el.innerHTML = ''; return; }
    if (!st.demo && st.installed !== true) { el.innerHTML = `<div class="note w">${icon('alert')}<span class="grow"><b>${st.installed === 'stopped' ? 'De printerdienst staat uit' : 'De printerdienst (CUPS) is nog niet geïnstalleerd'}</b>${st.installed === 'stopped' ? 'Start hem opnieuw om af te drukken.' : 'Eén keer installeren (5 à 10 minuten): CUPS, LibreOffice voor Word/Excel/PowerPoint en voorbeelden van elke pagina.'}</span><button class="btn sm pri" data-install>${icon('download', 'sm')}${st.installed === 'stopped' ? 'Starten' : 'Installeren'}</button></div>`; return; }
    if (st.queue && !st.queue.ok) { el.innerHTML = `<div class="note w">${icon('alert')}<span class="grow"><b>De wachtrij is nog niet klaar</b>${esc(st.queue.error || '')}</span><button class="btn sm pri" data-setup>${icon('wrench', 'sm')}Printer instellen</button></div>`; return; }
    if (st.queue && st.queue.state === 'stopped') { el.innerHTML = `<div class="note w">${icon('alert')}<span class="grow"><b>De wachtrij is gestopt</b>${esc(st.queue.message || 'CUPS stopte na een fout.')}</span><button class="btn sm pri" data-restart="queue">${icon('play', 'sm')}Wachtrij herstarten</button></div>`; return; }
    el.innerHTML = '';
  }
  function drawStatus() {
    const s = st.state; const el = $('[data-status]', root);
    $('[data-sub]', root).textContent = st.configured ? `${st.model || 'Printer'}${st.ip ? ` · ${st.ip}` : ''}` : 'Nog niet ingesteld';
    const web = $('[data-web]', root); web.hidden = !st.webUrl; if (st.webUrl) web.href = st.webUrl;
    el.hidden = !st.configured;
    if (!st.configured) return;
    const sup = (kind, label, ic) => { const x = (st.supplies || []).find((y) => y.kind === kind); if (!x) return ''; const v = x.level; const c = v == null ? '' : v <= (kind === 'drum' ? 10 : 15) ? (v <= 5 ? 'b' : 'w') : '';
      return `<div class="supply"><b>${icon(ic, 'xs')} ${label}</b><span class="pc ${c === 'b' ? 'late' : ''}" data-sup="${kind}">${v == null ? (x.someLeft ? 'genoeg' : '?') : `${v}%`}</span><div class="meter ${c}"><span style="width:${v == null ? (x.someLeft ? 60 : 0) : Math.max(2, v)}%"></span></div><small>${esc(x.name)}${c ? ' · bestel er tijdig een nieuwe' : ''}</small></div>`; };
    el.innerHTML = `<div class="pr-status"><span class="pic ${esc(s.tone)}" aria-hidden="true">${icon(s.icon)}</span><span class="grow" style="min-width:0"><b>${esc(s.label)}</b><small>${esc(s.detail || '')}</small></span><button class="btn ghost icon sm" data-refresh title="Vernieuwen" aria-label="Status vernieuwen">${icon('refresh', 'sm')}</button></div>
      <div class="col" style="gap:12px;margin-top:14px">${sup('toner', 'Toner', 'toner')}${sup('drum', 'Drum', 'drum')}${!(st.supplies || []).length ? '<p class="small muted">Toner en drum zijn niet uit te lezen (staat SNMP aan op de printer?).</p>' : ''}</div>
      ${(st.trays || []).length ? `<div class="sec-title">Papier</div><div class="row" style="flex-wrap:wrap;gap:6px">${st.trays.map((t) => `<span class="pill ${t.state === 'empty' ? (t.manual ? '' : 'warn') : t.state === 'ok' ? 'ok' : ''}" title="${t.manual ? 'Handinvoer: leeg is hier normaal' : ''}">${esc(t.name)} · ${t.state === 'empty' ? 'leeg' : t.state === 'ok' ? (t.level != null ? `${t.level}%` : 'papier') : '?'}</span>`).join('')}</div>` : ''}
      <div class="kvs" style="margin-top:12px"><div><small>Paginateller</small><b class="num" data-pages>${st.pages == null ? '–' : st.pages.toLocaleString('nl-BE')}</b></div><div><small>Driver</small><b title="${esc(st.driverNote || '')}">${esc({ everywhere: 'IPP Everywhere', driverless: 'Driverless', ps: 'PostScript', pcl: 'PCL 6' }[st.driver] || (st.driver || 'nog niet ingesteld'))}</b></div></div>
      <div class="sec-title">Onderhoud</div>
      <div class="wacts"><button data-test>${icon('printer', 'sm')}Testpagina</button><button data-restart="queue">${icon('refresh', 'sm')}Wachtrij herstarten</button><button data-restart="service">${icon('power', 'sm')}Dienst herstarten</button>${st.webUrl ? `<a href="${esc(st.webUrl)}" target="_blank" rel="noopener">${icon('ext', 'sm')}Webpagina printer</a>` : ''}</div>
      ${(st.reasons || []).length ? `<p class="tiny muted" style="margin-top:8px">Printer meldt: ${esc(st.reasons.join(', '))}</p>` : ''}
      <p class="tiny faint" style="margin-top:8px">${st.at ? `Bijgewerkt ${esc(ago(st.at))}${st.sources && (st.sources.ipp || st.sources.snmp) ? ` · via ${[st.sources.ipp && 'IPP', st.sources.snmp && 'SNMP'].filter(Boolean).join(' + ')}` : ''}` : ''}${st.webUrl ? ' · de webpagina van de printer werkt enkel thuis (of via Tailscale)' : ''}</p>`;
    const pc = $('[data-pages]', root); if (pc && st.pages != null) countUp(pc, st.pages);
  }

  // ---------------------------------------------------------------- afdrukken: kiezen, voorbeeld, opties
  function pick() { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = ACCEPT; inp.multiple = true; inp.onchange = () => upload([...inp.files]); inp.click(); }
  async function upload(files) {
    if (!files.length) return;
    const max = (st && st.maxMb) || 50;
    for (const f of files) if (f.size > max * 1024 * 1024) { toast(`${f.name} is te groot (max ${max} MB)`, { err: true }); return; }
    const box = $('[data-print]', root);
    box.innerHTML = `<div class="pr-drop" style="cursor:default"><span class="spinner lg" style="color:var(--p)"></span><b>Uploaden…</b><p data-prog>${files.length === 1 ? esc(files[0].name) : `${files.length} bestanden`}</p><div class="prog" style="width:220px;margin-top:6px"><i data-bar></i></div></div>`;
    try {
      const fd = new FormData(); for (const f of files) fd.append('file', f, f.name);
      const res = await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest(); x.open('POST', '/api/printer/docs');
        x.upload.onprogress = (ev) => { if (ev.lengthComputable) { const b = $('[data-bar]', box); if (b) b.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`; } };
        x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch { /* */ } if (x.status === 401) { bus.emit('logout'); reject(new Error('Niet ingelogd')); } else if (x.status >= 400) reject(new Error(d.error || `Fout ${x.status}`)); else resolve(d); };
        x.onerror = () => reject(new Error('Upload mislukt (verbinding)'));
        x.send(fd);
      });
      docs = [...docs, ...res]; cur = res[0]; opts = defaults(); drawPrint(); watchDoc(cur.id);
    } catch (e) { fail(e); drawPrint(); }
  }
  async function watchDoc(id) {
    for (let i = 0; i < 400 && alive; i++) {
      let d; try { d = await api('GET', `/api/printer/docs/${id}`); } catch { return; }
      const k = docs.findIndex((x) => x.id === id); if (k >= 0) docs[k] = d; if (cur && cur.id === id) { const changed = cur.status !== d.status; cur = d; if (changed) drawPrint(); }
      if (d.status === 'ready' || d.status === 'error') return;
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  const parseRanges = (s, max) => { const v = String(s || '').replace(/\s/g, ''); if (!v) return null; const out = []; for (const part of v.split(/[,;]/)) { const m = part.match(/^(\d+)(?:-(\d+)?)?$/); if (!m) return 'bad'; const a = Number(m[1]); const b = m[2] ? Number(m[2]) : part.endsWith('-') ? max : a; if (a < 1 || b < a || (max && a > max)) return 'bad'; out.push([a, Math.min(b, max || b)]); } return out; };
  function summary() {
    if (!cur || !cur.pages) return '';
    const r = parseRanges(opts.pages, cur.pages); if (r === 'bad') return '<span class="late">Ongeldige pagina\'s (bv. 1-3,5)</span>';
    const sel = r ? r.reduce((a, [x, y]) => a + y - x + 1, 0) : cur.pages;
    const sides = Math.ceil(sel / opts.numberUp); const sheets = (opts.sides === 'one-sided' ? sides : Math.ceil(sides / 2)) * opts.copies;
    return `${sel} ${sel === 1 ? 'pagina' : "pagina's"}${opts.copies > 1 ? ` × ${opts.copies}` : ''} · <b>${sheets} ${sheets === 1 ? 'vel' : 'vellen'}</b>${opts.sides !== 'one-sided' ? ' · recto-verso' : ''}`;
  }
  function drawPrint() {
    const box = $('[data-print]', root); if (!box) return;
    if (st && !st.configured) {
      box.innerHTML = `<div class="card-head"><h3>${icon('printer')}Printer instellen</h3></div>
        <div class="empty" style="padding-top:8px"><div class="ei">${icon('printer', 'lg')}</div><b>Welke printer wil je gebruiken?</b><div class="small">Vul het IP-adres van je printer in. Geef hem in je modem een vast IP, zodat het nooit verandert.</div></div>
        <div class="row" style="max-width:440px;margin:0 auto;width:100%"><input data-ipq placeholder="bv. 192.168.50.18" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="IP-adres van de printer"><button class="btn" data-ipt>${icon('wifi', 'sm')}Testen</button><button class="btn pri" data-ips>Bewaren</button></div>
        <div data-ipr style="max-width:440px;margin:10px auto 0;width:100%"></div>
        <p class="small muted" style="text-align:center;margin-top:auto">Admin-login en andere opties vind je bij <a href="#/instellingen/printer">Instellingen → Printer</a>.</p>`;
      $('[data-ipt]', box).onclick = async () => { const out = $('[data-ipr]', box); out.innerHTML = '<div class="row muted small"><span class="spinner"></span>Printer zoeken…</div>'; try { const r = await api('POST', '/api/printer/test', { ip: $('[data-ipq]', box).value.trim() }); out.innerHTML = `<div class="note ${r.ok ? 'ok' : 'b'}">${icon(r.ok ? 'check' : 'alert')}<span>${esc(r.text)}</span></div>`; } catch (x) { out.innerHTML = errorBox('Test mislukt', x.message); } };
      $('[data-ips]', box).onclick = async () => { try { const r = await api('POST', '/api/printer/settings', { ip: $('[data-ipq]', box).value.trim() }); toast('Printer bewaard', { icon: 'printer' }); if (r.task) followTask(r.task); else loadStatus(); } catch (x) { fail(x); } };
      return;
    }
    if (!cur) {
      box.innerHTML = `<div class="card-head"><h3>${icon('printer')}Afdrukken</h3></div>
        <label class="pr-drop fill" data-drop tabindex="0"><span class="big">${icon('upload', 'lg')}</span><b>${isMobile() ? 'Tik om een bestand te kiezen' : 'Sleep een bestand hierheen of klik om te kiezen'}</b><p>PDF, foto's (JPG, PNG, HEIC), Word, Excel, PowerPoint of tekst · max ${(st && st.maxMb) || 50} MB</p><p class="tiny faint">${'share' in navigator && isMobile() ? 'Tip: in eender welke app op je gsm kan je ook Delen → Rawendpaneel kiezen.' : 'Wordt na het afdrukken van de server gewist.'}</p></label>`;
      const drop = $('[data-drop]', box);
      drop.onclick = (e) => { e.preventDefault(); pick(); };
      drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
      return;
    }
    const q = (st && st.options) || { trays: ['auto'], media: ['a4'], sides: ['one-sided'], numberUp: [1, 2, 4] };
    const others = docs.filter((d) => d.id !== cur.id);
    const ready = cur.status === 'ready';
    box.innerHTML = `<div class="pr-doc-head"><span class="fileic">${esc(cur.ext === 'html' ? 'tekst' : cur.ext)}</span><span class="grow" style="min-width:0"><b class="ellipsis" style="display:block">${esc(cur.name.replace(/\.html$/, ''))}</b><small class="muted">${cur.status === 'ready' ? `${cur.pages} ${cur.pages === 1 ? 'pagina' : "pagina's"} · ${fmtBytes(cur.size)}` : cur.status === 'error' ? '<span class="late">Kon niet omgezet worden</span>' : '<span class="row" style="gap:6px"><span class="spinner" style="width:12px;height:12px"></span>Wordt klaargemaakt…</span>'}</small></span>
        ${others.length ? `<button class="btn sm" data-next title="Volgend bestand">${others.length} meer ${icon('right', 'xs')}</button>` : ''}<button class="btn ghost icon sm" data-add title="Nog een bestand" aria-label="Nog een bestand">${icon('plus', 'sm')}</button><button class="btn ghost icon sm" data-drop-doc title="Weg" aria-label="Bestand weghalen">${icon('x', 'sm')}</button></div>
      <div class="pr-prev ${cur.preview === 'image' || cur.pages === 1 ? 'one' : ''}" data-prev>${previewHtml()}</div>
      ${cur.note ? `<p class="tiny muted" style="margin-top:6px">${esc(cur.note)}</p>` : ''}
      <div class="pr-opts" style="margin-top:12px">
        <label class="field"><span>Exemplaren</span><div class="stepper"><button type="button" data-step="-1" aria-label="Minder">${icon('minus', 'sm')}</button><input data-o="copies" inputmode="numeric" value="${opts.copies}" aria-label="Aantal exemplaren"><button type="button" data-step="1" aria-label="Meer">${icon('plus', 'sm')}</button></div></label>
        <label class="field"><span>Pagina's</span><input data-o="pages" value="${esc(opts.pages)}" placeholder="Alle (of bv. 1-3,5)" inputmode="text" autocomplete="off"></label>
        <label class="field"><span>Recto-verso</span><select data-o="sides">${(q.sides.length ? q.sides : ['one-sided']).map((s) => `<option value="${s}" ${s === opts.sides ? 'selected' : ''}>${SIDES[s]}</option>`).join('')}</select></label>
        <label class="field"><span>Richting</span><div class="seg block" data-orient>${[['auto', 'Auto'], ['portrait', 'Staand'], ['landscape', 'Liggend']].map(([k, l]) => `<button type="button" data-ori="${k}" class="${opts.orientation === k ? 'on' : ''}">${l}</button>`).join('')}</div></label>
        <label class="field"><span>Papier</span><select data-o="media">${q.media.map((m) => `<option value="${m}" ${m === opts.media ? 'selected' : ''}>${MEDIA[m] || m}</option>`).join('')}</select></label>
        <label class="field"><span>Pagina's per blad</span><select data-o="numberUp">${q.numberUp.map((n) => `<option value="${n}" ${n === opts.numberUp ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="field full"><span>Papierlade</span><select data-o="tray">${q.trays.map((t) => `<option value="${esc(t)}" ${t === opts.tray ? 'selected' : ''}>${esc(TRAY(t))}</option>`).join('')}</select></label>
      </div>
      <div class="row" style="margin-top:12px;flex-wrap:wrap"><span class="small muted grow" data-sum>${summary()}</span><span class="tag n">${icon('sun', 'xs')}zwart-wit</span><button class="btn pri lg" data-go ${ready ? '' : 'disabled'}>${icon('printer', 'sm')}Afdrukken</button></div>`;
    dimPages();
  }
  function previewHtml() {
    if (cur.status === 'error') return `<div style="grid-column:1/-1">${errorBox('Dit bestand kon niet omgezet worden', cur.error || '')}</div>`;
    if (cur.status !== 'ready') return Array.from({ length: Math.min(4, cur.pages || 2) }, () => '<div class="pg"><span class="skel" style="position:absolute;inset:10px"></span></div>').join('');
    const land = opts.orientation === 'landscape' || (opts.orientation === 'auto' && cur.landscape) ? 'land' : '';
    if (cur.preview === 'png') return Array.from({ length: cur.previews || 1 }, (_, i) => `<div class="pg ${land}" data-pg="${i + 1}"><img loading="lazy" alt="Pagina ${i + 1}" src="/api/printer/docs/${cur.id}/page/${i + 1}"><span class="pn">${i + 1}</span></div>`).join('') + (cur.pages > (cur.previews || 0) ? `<div class="pg" style="background:var(--card)"><span class="small muted" style="padding:10px;text-align:center">+ ${cur.pages - (cur.previews || 0)} ${cur.pages - (cur.previews || 0) === 1 ? 'pagina' : "pagina's"}</span></div>` : '');
    if (cur.preview === 'image') return `<div class="pg ${land}" data-pg="1"><img alt="Voorbeeld" src="/api/printer/docs/${cur.id}/page/1"><span class="pn">1</span></div>`;
    if (cur.preview === 'pdf' || cur.preview === 'html' || cur.preview === 'text') return `<iframe title="Voorbeeld" src="/api/printer/docs/${cur.id}/file" ${cur.preview === 'pdf' ? '' : 'sandbox=""'}></iframe>`;
    return `<div class="pg"><span class="small muted" style="padding:14px;text-align:center">${icon('file', 'lg')}<br>Voorbeeld volgt op je server</span></div>`;
  }
  function dimPages() {
    const r = cur && cur.pages ? parseRanges(opts.pages, cur.pages) : null;
    $$('[data-pg]', root).forEach((p) => { const n = Number(p.dataset.pg); p.classList.toggle('skip', Array.isArray(r) && !r.some(([a, b]) => n >= a && n <= b)); });
    const s = $('[data-sum]', root); if (s) s.innerHTML = summary();
    const go = $('[data-go]', root); if (go) go.disabled = !cur || cur.status !== 'ready' || r === 'bad';
  }
  root.addEventListener('input', debounce((e) => {
    const o = e.target.closest('[data-o]'); if (!o) return;
    const k = o.dataset.o; opts[k] = k === 'copies' ? Math.max(1, Math.min(99, Number(o.value) || 1)) : k === 'numberUp' ? Number(o.value) : o.value;
    dimPages();
  }, 120));
  root.addEventListener('change', (e) => { const o = e.target.closest('select[data-o]'); if (!o) return; opts[o.dataset.o] = o.dataset.o === 'numberUp' ? Number(o.value) : o.value; dimPages(); });

  // ---------------------------------------------------------------- wachtrij + geschiedenis
  async function loadJobs() {
    try { jobs = await api('GET', '/api/printer/jobs'); } catch (e) { $('[data-qlist]', root).innerHTML = errorBox('Wachtrij niet beschikbaar', e.message); return; }
    if (!alive) return;
    drawJobs();
  }
  const jobRow = (j, hist) => { const [label, tone] = JOBST[j.status] || [j.status, ''];
    const n = j.opts ? j.opts.impressions || j.pages : j.pages;
    return `<div class="job" data-job="${esc(j.id)}"><span class="fileic" style="width:34px;height:34px">${icon(j.status === 'done' ? 'tick' : j.status === 'error' ? 'alert' : 'printer', 'sm')}</span>
      <span class="grow"><b>${esc((j.name || '').replace(/\.html$/, ''))}</b><small>${esc(when(j.at))} · ${n || '?'} ${n === 1 ? 'pagina' : "pagina's"}${j.opts && j.opts.copies > 1 ? ` (${j.opts.copies} ex.)` : ''}${j.opts && j.opts.sides && j.opts.sides !== 'one-sided' ? ' · recto-verso' : ''}${j.message && !hist ? ` · ${esc(j.message)}` : ''}</small>${j.status === 'printing' ? '<div class="prog ind"><i></i></div>' : ''}</span>
      <span class="pill ${tone}">${label}</span>
      ${hist ? (j.canReprint ? `<button class="btn ghost icon sm" data-reprint title="Opnieuw afdrukken" aria-label="Opnieuw afdrukken">${icon('refresh', 'sm')}</button>` : '') : `<button class="btn ghost icon sm" data-cancel title="Annuleren" aria-label="Annuleren">${icon('x', 'sm')}</button>`}</div>`; };
  function drawJobs() {
    $('[data-qcount]', root).textContent = jobs.active.length ? `${jobs.active.length} bezig of wachtend` : '';
    $('[data-qlist]', root).innerHTML = jobs.active.length ? `<div class="jobs">${jobs.active.map((j) => jobRow(j, false)).join('')}</div>` : emptyState('check', 'Wachtrij leeg', 'Alles is afgedrukt.', '', true);
    $('[data-hcount]', root).textContent = jobs.history.length ? `${jobs.history.reduce((a, j) => a + (j.status === 'done' ? (j.opts && j.opts.impressions) || j.pages || 0 : 0), 0)} pagina's` : '';
    $('[data-hlist]', root).innerHTML = jobs.history.length ? jobs.history.slice(0, 40).map((j) => jobRow(j, true)).join('') + `<p class="tiny faint" style="margin-top:8px">Bestanden worden ${st && st.keepMin ? `${st.keepMin} minuten` : 'kort'} na het afdrukken van de server gewist; daarna kan je niet meer opnieuw afdrukken.</p>` : emptyState('clock', 'Nog niets afgedrukt', '', '', true);
  }

  // ---------------------------------------------------------------- klikken
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-retry]')) { loadStatus(); return; }
    if (e.target.closest('[data-refresh]')) { const b = e.target.closest('[data-refresh]'); b.disabled = true; try { st = await api('POST', '/api/printer/refresh'); drawStatus(); drawBanner(); } catch (x) { fail(x); } b.disabled = false; return; }
    const step = e.target.closest('[data-step]'); if (step) { opts.copies = Math.max(1, Math.min(99, opts.copies + Number(step.dataset.step))); $('[data-o="copies"]', root).value = opts.copies; dimPages(); return; }
    const ori = e.target.closest('[data-ori]'); if (ori) { opts.orientation = ori.dataset.ori; $$('[data-ori]', root).forEach((b) => b.classList.toggle('on', b === ori)); const p = $('[data-prev]', root); if (p && cur) p.innerHTML = previewHtml(); dimPages(); return; }
    if (e.target.closest('[data-add]')) { pick(); return; }
    if (e.target.closest('[data-next]')) { const i = docs.findIndex((d) => d.id === cur.id); cur = docs[(i + 1) % docs.length]; opts = defaults(); drawPrint(); return; }
    if (e.target.closest('[data-drop-doc]')) { const id = cur.id; docs = docs.filter((d) => d.id !== id); cur = docs[0] || null; opts = defaults(); drawPrint(); api('DELETE', `/api/printer/docs/${id}`).catch(() => {}); return; }
    const go = e.target.closest('[data-go]');
    if (go) {
      go.disabled = true; go.innerHTML = '<span class="spinner"></span>Versturen…';
      try {
        const j = await api('POST', '/api/printer/print', { doc: cur.id, options: opts });
        toast(`Naar de printer gestuurd: ${(cur.name || '').replace(/\.html$/, '')}`, { icon: 'printer' });
        docs = docs.filter((d) => d.id !== cur.id); cur = docs[0] || null; opts = defaults(); drawPrint();
        jobs.active.unshift(j); drawJobs(); loadJobs();
      } catch (x) { fail(x); go.disabled = false; go.innerHTML = `${icon('printer', 'sm')}Afdrukken`; }
      return;
    }
    const jr = e.target.closest('[data-job]');
    if (jr && e.target.closest('[data-cancel]')) { try { await api('POST', `/api/printer/jobs/${jr.dataset.job}/cancel`); removeAnimated(jr, loadJobs); toast('Geannuleerd'); } catch (x) { fail(x); } return; }
    if (jr && e.target.closest('[data-reprint]')) { try { await api('POST', `/api/printer/jobs/${jr.dataset.job}/reprint`); toast('Opnieuw naar de printer gestuurd', { icon: 'printer' }); loadJobs(); } catch (x) { fail(x); } return; }
    if (e.target.closest('[data-test]')) { const b = e.target.closest('[data-test]'); b.disabled = true; try { await api('POST', '/api/printer/testpage'); toast('Testpagina verstuurd', { icon: 'printer' }); loadJobs(); } catch (x) { fail(x); } b.disabled = false; return; }
    const rs = e.target.closest('[data-restart]');
    if (rs) {
      const svc = rs.dataset.restart === 'service';
      if (svc && !(await confirmSheet('De printerdienst (CUPS) herstart. Opdrachten in de wachtrij blijven bewaard.', { title: 'Printerdienst herstarten?', ok: 'Herstarten' }))) return;
      rs.disabled = true; try { const r = await api('POST', '/api/printer/restart', { what: svc ? 'service' : 'queue' }); toast(r.text || 'Klaar', { icon: 'tick' }); loadStatus(); loadJobs(); } catch (x) { fail(x); } rs.disabled = false; return;
    }
    if (e.target.closest('[data-install]') || e.target.closest('[data-setup]')) {
      const inst = !!e.target.closest('[data-install]');
      try { const r = await api('POST', inst ? '/api/printer/install' : '/api/printer/setup'); followTask(r.task); } catch (x) { fail(x); }
    }
  });
  function followTask(id) {
    const el = $('[data-banner]', root);
    el.innerHTML = `<div class="card" style="margin-bottom:12px"><div class="card-head"><h3>${icon('wrench')}Printer instellen</h3><span class="spinner" data-sp></span></div><pre class="log" data-tlog style="max-height:220px"></pre></div>`;
    const tick = async () => {
      let j; try { j = await api('GET', `/api/printer/tasks/${id}`); } catch { return; }
      const log = $('[data-tlog]', el); if (log) { log.textContent = j.log; log.scrollTop = log.scrollHeight; }
      if (j.status === 'running' && alive) { setTimeout(tick, 1000); return; }
      const sp = $('[data-sp]', el); if (sp) sp.outerHTML = j.status === 'ok' ? '<span class="pill ok">klaar</span>' : '<span class="pill bad">mislukt</span>';
      toast(j.status === 'ok' ? 'Printer is klaar om af te drukken' : (j.error || 'Mislukt'), j.status === 'ok' ? { icon: 'printer' } : { err: true });
      setTimeout(loadStatus, 800);
    };
    tick();
  }
  // slepen op de hele pagina (laptop)
  const onDrag = (e) => { if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); const d = $('[data-drop]', root); if (d) d.classList.toggle('over', e.type === 'dragover'); };
  const onDrop = (e) => { if (!e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); upload([...e.dataTransfer.files]); };
  root.addEventListener('dragover', onDrag); root.addEventListener('dragleave', onDrag); root.addEventListener('drop', onDrop);

  // ---------------------------------------------------------------- binnenkomen via delen, notities, klembord of morgen klaarleggen
  async function intake() {
    if (ctx.query.fout) toast(ctx.query.fout, { err: true });
    const ids = (ctx.query.docs || ctx.query.doc || '').split(',').filter((x) => /^[a-f0-9]{16}$/.test(x));
    for (const id of ids) { try { const d = await api('GET', `/api/printer/docs/${id}`); docs.push(d); } catch { /* */ } }
    if (ctx.query.gedeeld && 'caches' in window) {
      try {
        const c = await caches.open('share-inbox'); const keys = await c.keys(); const files = []; let text = null;
        for (const k of keys) { const r = await c.match(k); if (k.url.endsWith('/text')) text = await r.json(); else { const b = await r.blob(); files.push(new File([b], decodeURIComponent(r.headers.get('X-Name') || 'gedeeld'), { type: b.type })); } await c.delete(k); }
        if (files.length) await upload(files);
        else if (text && (text.text || text.url || text.title)) { const html = `<h1>${esc(text.title || 'Gedeeld')}</h1>${text.text ? `<p>${esc(text.text).replace(/\n/g, '<br>')}</p>` : ''}${text.url ? `<p>${esc(text.url)}</p>` : ''}`; const d = await api('POST', '/api/printer/docs/text', { title: text.title || 'Gedeeld', html }); docs.push(d); }
      } catch (e) { fail(e); }
      history.replaceState(null, '', '#/printer');
    }
    if (docs.length && !cur) { cur = docs[0]; drawPrint(); for (const d of docs) if (d.status !== 'ready' && d.status !== 'error') watchDoc(d.id); }
  }

  await loadStatus(); loadJobs(); intake();
  unsubs.push(Live.on('printer', debounce((d) => { loadJobs(); if (!d || !d.doc) loadStatus(); else if (cur && d.doc === cur.id) watchDoc(cur.id); }, 250)));
  timers.push(setInterval(() => { if (!document.hidden) { loadStatus(); if (jobs.active.length) loadJobs(); } }, 20000));
  return { cleanup: () => { alive = false; unsubs.forEach((u) => u()); timers.forEach(clearInterval); }, update: async (r) => { ctx.query = r.query; await intake(); return true; } };
}
