/* Delen: gedeeld klembord tussen gsm en laptop + bestanden delen met een link die vanzelf vervalt.
   Bestanden kan je hier ook meteen bekijken (pdf, foto, video, muziek, tekst) en afdrukken, zonder ze eerst te downloaden. */
import { $, $$, esc, icon, api, toast, fail, menu, confirmSheet, choose, prompt, sheet, copyText, ago, fmtBytes, debounce, emptyState, bus, skel, removeAnimated, isMobile } from '../core.js';
import { printHtml, textToHtml } from '../print.js';
import * as Live from '../live.js';

const EXPIRY = [[1, '1 uur'], [24, '1 dag'], [72, '3 dagen'], [168, '1 week'], [720, '30 dagen']];
const KIND = { pdf: 'PDF', image: 'Foto', video: 'Video', audio: 'Audio', text: 'Tekst' };
const URL_RE = /(https?:\/\/[^\s<]+)/g;
const ext = (n) => ((String(n).match(/\.([a-z0-9]{1,5})$/i) || [])[1] || 'bestand').toLowerCase();
function left(t) { const m = Math.round((t - Date.now()) / 60000); if (m <= 0) return 'verlopen'; if (m < 60) return `nog ${m} min`; if (m < 1410) return `nog ${Math.round(m / 60)} u`; return `nog ${Math.round(m / 1440)} d`; }
const linkify = (t) => esc(t).replace(URL_RE, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const printClip = (c) => printHtml(c.text.split(/\n/)[0].slice(0, 60) || 'Klembord', textToHtml(c.text));

export default async function share(root, ctx) {
  let clips = null, files = null, hours = 24, q = '', tab = ctx.query.tab === 'bestanden' ? 'files' : 'clip';
  const open = new Set(); // uitgeklapte lange teksten
  ctx.layout('', 'sh-main');
  ctx.setFab(null, { hide: true });
  root.innerHTML = `<div class="sh-page">
    <div class="top"><a class="iconbtn back" href="#/meer" aria-label="Terug">${icon('left')}</a><div class="ib hero">${icon('clip')}</div><div class="grow"><h1>Delen</h1><p>Tekst van je gsm naar je laptop (en terug), of een bestand met een link. Bekijken en afdrukken kan meteen hier.</p></div></div>

    <section class="card sh-compose" data-compose>
      <textarea data-txt rows="3" placeholder="Typ of plak hier tekst… of sleep een bestand op deze pagina" aria-label="Tekst om te delen"></textarea>
      <div class="sh-bar">
        <button class="btn sm" data-paste>${icon('paste', 'sm')}Plakken</button>
        <button class="btn sm" data-pick>${icon('upload', 'sm')}Bestand</button>
        <span class="grow"></span>
        <span class="tiny faint desk-only">Ctrl + Enter</span>
        <button class="btn pri" data-send>${icon('send', 'sm')}Delen</button>
      </div>
      <div class="sh-exp"><span class="small muted">${icon('clock', 'xs')} Een bestandslink werkt</span><div class="chips" data-exp>${EXPIRY.map(([h, l]) => `<button class="chip ${h === hours ? 'on' : ''}" data-h="${h}">${l}</button>`).join('')}</div></div>
      <div data-up></div>
      <input type="file" data-file hidden multiple>
    </section>

    <div class="tabs m-only" data-tabs><button data-tab="clip">Klembord <span class="pill" data-nclip></span></button><button data-tab="files">Bestanden <span class="pill" data-nfiles></span></button></div>
    <div class="sh-grid">
      <section class="card" data-pane="clip">
        <div class="card-head"><h3>${icon('clip')}Klembord</h3><div class="row" style="gap:6px"><label class="sbox sh-q" data-qwrap hidden>${icon('search', 'sm')}<input data-q type="search" placeholder="Zoeken" aria-label="Zoeken in het klembord"></label><button class="btn sm ghost" data-clearall hidden>${icon('trash', 'sm')}Wissen</button></div></div>
        <div data-clips>${skel(3, { avatar: false })}</div>
      </section>
      <section class="card" data-pane="files">
        <div class="card-head"><h3>${icon('link')}Gedeelde bestanden</h3><span class="small faint" data-fsum></span></div>
        <div data-files>${skel(3)}</div>
      </section>
    </div>
    <div class="sh-dropzone" data-dz hidden><div>${icon('upload', 'lg')}<b>Laat los om te delen</b><span>Je krijgt meteen een link</span></div></div>
  </div>`;

  const setTab = (t) => { tab = t; $$('[data-tab]', root).forEach((b) => b.classList.toggle('on', b.dataset.tab === t)); $$('[data-pane]', root).forEach((p) => p.classList.toggle('m-hide', p.dataset.pane !== t)); };
  setTab(tab);

  // ---------------------------------------------------------------- klembord
  async function loadClips() { try { clips = await api('GET', '/api/clipboard'); } catch (e) { $('[data-clips]', root).innerHTML = `<p class="small muted">Klembord niet beschikbaar: ${esc(e.message)}</p>`; return; } drawClips(); }
  function drawClips() {
    if (!clips) return;
    $('[data-clearall]', root).hidden = !clips.some((c) => !c.pinned);
    $('[data-qwrap]', root).hidden = clips.length < 5 && !q;
    $('[data-nclip]', root).textContent = clips.length || '';
    const list = q ? clips.filter((c) => c.text.toLowerCase().includes(q)) : clips;
    const el = $('[data-clips]', root);
    if (!clips.length) { el.innerHTML = emptyState('clip', 'Nog niets gedeeld', 'Wat je hier deelt, kan je op je andere toestel meteen kopiëren.', '', true); return; }
    if (!list.length) { el.innerHTML = emptyState('search', 'Niets gevonden', `Geen tekst met "${esc(q)}".`, '', true); return; }
    el.innerHTML = list.map((c) => {
      const long = c.text.length > 280 || c.text.split('\n').length > 6;
      const urls = c.text.match(URL_RE) || [];
      return `<div class="clip ${c.pinned ? 'pinned' : ''}" data-id="${esc(c.id)}">
        <div class="tx ${long && !open.has(c.id) ? 'cut' : ''}">${linkify(c.text)}</div>
        ${long ? `<button class="linkbtn tiny" data-more>${open.has(c.id) ? 'Minder tonen' : 'Alles tonen'}</button>` : ''}
        <div class="mt">${icon(c.from === 'gsm' ? 'bell' : 'layout', 'xs')}<span>${c.from === 'gsm' ? 'van gsm' : 'van laptop'} · ${esc(ago(c.createdAt))}</span>${c.pinned ? `<span class="tag" style="padding:1px 7px">${icon('pinned', 'xs')}vast</span>` : ''}
          <div class="act">${urls.length === 1 ? `<a class="btn ghost icon sm" href="${esc(urls[0])}" target="_blank" rel="noopener" title="Link openen" aria-label="Link openen">${icon('ext', 'sm')}</a>` : ''}<button class="btn sm pri" data-copy>${icon('copy', 'sm')}Kopieer</button><button class="btn ghost icon sm" data-cprint aria-label="Afdrukken" title="Afdrukken">${icon('printer', 'sm')}</button><button class="btn ghost icon sm" data-cmenu aria-label="Meer">${icon('more', 'sm')}</button></div></div></div>`;
    }).join('');
  }
  async function sendText(text) {
    text = (text || '').trim(); if (!text) { $('[data-txt]', root).focus(); toast('Typ of plak eerst iets'); return; }
    try { await api('POST', '/api/clipboard', { text }); $('[data-txt]', root).value = ''; toast('Gedeeld', { icon: 'clip' }); setTab('clip'); loadClips(); } catch (e) { fail(e); }
  }

  // ---------------------------------------------------------------- bestanden
  async function loadFiles() { try { files = await api('GET', '/api/shares'); } catch (e) { $('[data-files]', root).innerHTML = `<p class="small muted">Bestanden niet beschikbaar: ${esc(e.message)}</p>`; return; } drawFiles(); }
  function drawFiles() {
    if (!files) return;
    const active = files.filter((f) => f.expiresAt > Date.now());
    $('[data-nfiles]', root).textContent = active.length || '';
    $('[data-fsum]', root).textContent = active.length ? `${active.length} · ${fmtBytes(active.reduce((a, f) => a + (f.size || 0), 0))}` : '';
    const el = $('[data-files]', root);
    if (!active.length) { el.innerHTML = emptyState('link', 'Nog geen gedeelde bestanden', 'Sleep een bestand op deze pagina of tik op <b>Bestand</b>. Een link vervalt vanzelf.', '', true); return; }
    el.innerHTML = active.map((f) => {
      const thumb = f.view === 'image' ? `<img src="/api/shares/${esc(f.id)}/view" alt="" loading="lazy">` : esc(ext(f.name).slice(0, 4));
      const soon = f.expiresAt - Date.now() < 3600e3;
      const lim = f.maxDownloads ? ` / ${f.maxDownloads}` : '';
      return `<div class="sh-file" data-fid="${esc(f.id)}">
        <button class="fileic ${f.view === 'image' ? 'thumb' : ''}" data-fview aria-label="${f.view ? 'Bekijken' : 'Downloaden'}">${thumb}</button>
        <div class="grow" style="min-width:0"><b class="ellipsis" title="${esc(f.name)}">${esc(f.name)}</b>
          <small>${fmtBytes(f.size)} · <span class="${soon ? 'late' : ''}">${left(f.expiresAt)}</span><span class="desk-only"> · ${f.views || 0}× bekeken · ${f.downloads || 0}${lim}× gedownload</span></small></div>
        <div class="sh-acts">
          ${f.view ? `<button class="btn sm" data-fview title="Bekijken">${icon('eye', 'sm')}<span class="desk-only">Bekijken</span></button>` : `<a class="btn sm" href="/api/shares/${esc(f.id)}/download" download title="Downloaden">${icon('download', 'sm')}<span class="desk-only">Download</span></a>`}
          ${f.printable ? `<button class="btn ghost icon sm" data-fprint title="Afdrukken" aria-label="Afdrukken">${icon('printer', 'sm')}</button>` : ''}
          <button class="btn ghost icon sm desk-only" data-flink title="Link delen" aria-label="Link delen">${icon('link', 'sm')}</button>
          <button class="btn ghost icon sm" data-fmenu aria-label="Meer">${icon('more', 'sm')}</button>
        </div></div>`;
    }).join('');
  }
  const fullUrl = (f) => `${location.origin}${f.url}`;
  async function shareLink(f) {
    if (navigator.share && matchMedia('(pointer:coarse)').matches) { try { await navigator.share({ title: f.name, url: fullUrl(f) }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    copyText(fullUrl(f), 'Link gekopieerd');
  }
  async function printFile(f) {
    try { toast('Wordt klaargemaakt om af te drukken…', { icon: 'printer', ms: 1800 }); const d = await api('POST', `/api/shares/${f.id}/print`); location.hash = `#/printer?doc=${d.id}`; } catch (e) { fail(e); }
  }
  async function view(f) {
    if (!f.view) { location.href = `/api/shares/${f.id}/download`; return; }
    const src = `/api/shares/${f.id}/view`;
    let body = '';
    if (f.view === 'image') body = `<img src="${src}" alt="${esc(f.name)}">`;
    else if (f.view === 'video') body = `<video src="${src}" controls playsinline autoplay></video>`;
    else if (f.view === 'audio') body = `<div class="sh-audio">${icon('play', 'lg')}<audio src="${src}" controls autoplay></audio></div>`;
    else if (f.view === 'pdf') body = `<iframe src="${src}" title="${esc(f.name)}"></iframe>`;
    else body = `<pre data-text>Laden…</pre>`;
    const s = sheet({ title: f.name, sub: `${KIND[f.view] || ''} · ${fmtBytes(f.size)} · link ${left(f.expiresAt)}`, size: 'full',
      body: `<div class="sh-viewer ${f.view}">${body}</div>`,
      foot: `<a class="btn desk-only" href="${src}" target="_blank" rel="noopener">${icon('ext', 'sm')}Nieuw tabblad</a><a class="btn" href="/api/shares/${esc(f.id)}/download" download>${icon('download', 'sm')}Downloaden</a>${f.printable ? `<button class="btn" data-vprint>${icon('printer', 'sm')}Afdrukken</button>` : ''}<span class="grow"></span><button class="btn pri" data-vlink>${icon('link', 'sm')}Link delen</button>` });
    const pp = s.$('[data-vprint]'); if (pp) pp.onclick = () => { s.close(); printFile(f); };
    s.$('[data-vlink]').onclick = () => shareLink(f);
    if (f.view === 'text') { try { const t = await api('GET', `/api/shares/${f.id}/text`); const pre = s.$('[data-text]'); if (pre) pre.textContent = t.text + (t.cut ? '\n\n… (te lang om alles te tonen, open het in een nieuw tabblad)' : ''); } catch (e) { const pre = s.$('[data-text]'); if (pre) pre.textContent = e.message; } }
  }

  // ---------------------------------------------------------------- uploaden
  async function upload(list) {
    if (!list.length) return;
    setTab('files');
    let last = null;
    for (const file of list) {
      const box = $('[data-up]', root);
      const row = document.createElement('div'); row.className = 'sh-up';
      row.innerHTML = `<span class="fileic">${esc(ext(file.name).slice(0, 4))}</span><div class="grow" style="min-width:0"><b class="ellipsis">${esc(file.name)}</b><div class="prog" style="margin-top:6px"><i></i></div></div><small class="faint" data-pct>0%</small>`;
      box.appendChild(row);
      try {
        last = await new Promise((resolve, reject) => {
          const fd = new FormData(); fd.append('hours', hours); fd.append('file', file, file.name);
          const x = new XMLHttpRequest(); x.open('POST', '/api/shares');
          x.upload.onprogress = (ev) => { if (ev.lengthComputable) { const p = Math.round((ev.loaded / ev.total) * 100); $('.prog i', row).style.width = `${p}%`; $('[data-pct]', row).textContent = `${p}%`; } };
          x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch { /* */ } if (x.status === 401) { bus.emit('logout'); reject(new Error('Niet ingelogd')); } else if (x.status >= 400) reject(new Error(d.error || `Fout ${x.status}`)); else resolve(d); };
          x.onerror = () => reject(new Error('Upload mislukt (verbinding)'));
          x.send(fd);
        });
        row.remove(); await loadFiles();
      } catch (e) { row.remove(); fail(e); }
    }
    if (last) copyText(fullUrl(last), list.length > 1 ? 'Klaar! Link van het laatste bestand gekopieerd' : 'Klaar! Link gekopieerd');
  }

  // ---------------------------------------------------------------- invoer
  const txt = $('[data-txt]', root);
  $('[data-send]', root).onclick = () => sendText(txt.value);
  txt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendText(txt.value); } });
  // een foto of bestand plakken (Ctrl+V) deelt het meteen als bestand
  txt.addEventListener('paste', (e) => { const fl = [...(e.clipboardData?.files || [])]; if (fl.length) { e.preventDefault(); upload(fl.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `geplakt-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}${i ? `-${i}` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })))); } });
  $('[data-paste]', root).onclick = async () => {
    try { const t = await navigator.clipboard.readText(); if (t) { txt.value = t; txt.focus(); } else toast('Je klembord is leeg'); }
    catch { txt.focus(); toast('Houd lang ingedrukt in het vak en kies "Plak"'); }
  };
  if (!navigator.clipboard || !navigator.clipboard.readText) $('[data-paste]', root).hidden = true;
  $('[data-pick]', root).onclick = () => $('[data-file]', root).click();
  $('[data-file]', root).onchange = (e) => { upload([...e.target.files]); e.target.value = ''; };
  $$('[data-h]', root).forEach((b) => { b.onclick = () => { hours = Number(b.dataset.h); $$('[data-h]', root).forEach((x) => x.classList.toggle('on', x === b)); }; });
  $('[data-q]', root).addEventListener('input', debounce((e) => { q = e.target.value.trim().toLowerCase(); drawClips(); }, 120));

  // slepen op de hele pagina
  const dz = $('[data-dz]', root); let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const onEnter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; dz.hidden = false; };
  const onOver = (e) => { if (hasFiles(e)) e.preventDefault(); };
  const onLeave = (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; dz.hidden = true; } };
  const onDrop = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; dz.hidden = true; upload([...e.dataTransfer.files]); };
  root.addEventListener('dragenter', onEnter); root.addEventListener('dragover', onOver); root.addEventListener('dragleave', onLeave); root.addEventListener('drop', onDrop);

  // ---------------------------------------------------------------- klikken
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab]'); if (t) { setTab(t.dataset.tab); return; }
    const cl = e.target.closest('.clip[data-id]');
    if (cl) {
      const c = clips.find((x) => x.id === cl.dataset.id); if (!c) return;
      if (e.target.closest('[data-more]')) { if (open.has(c.id)) open.delete(c.id); else open.add(c.id); drawClips(); return; }
      if (e.target.closest('[data-copy]')) { copyText(c.text); return; }
      if (e.target.closest('[data-cprint]')) { printClip(c); return; }
      const m = e.target.closest('[data-cmenu]');
      if (m) {
        const urls = c.text.match(URL_RE) || [];
        menu(m, [
          ...urls.slice(0, 3).map((u) => ({ label: `Openen: ${u.replace(/^https?:\/\//, '').slice(0, 32)}`, icon: 'ext', onClick: () => window.open(u, '_blank', 'noopener') })),
          { label: 'Bewerken', icon: 'edit', onClick: () => { txt.value = c.text; txt.focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); } },
          { label: c.pinned ? 'Losmaken' : 'Vastzetten (wordt niet gewist)', icon: 'pinned', onClick: async () => { try { await api('PUT', `/api/clipboard/${c.id}`, { pinned: !c.pinned }); loadClips(); } catch (x) { fail(x); } } },
          { label: 'Als notitie bewaren', icon: 'note', onClick: async () => { try { await api('POST', '/api/notes', { title: '', body: c.text }); toast('Bewaard bij Notities', { icon: 'note' }); } catch (x) { fail(x); } } },
          ...(navigator.share ? [{ label: 'Delen met een app', icon: 'share', onClick: () => navigator.share({ text: c.text }).catch(() => {}) }] : []),
          { label: 'Afdrukken', icon: 'printer', onClick: () => printClip(c) },
          '-', { label: 'Verwijderen', icon: 'trash', danger: true, onClick: async () => { try { await api('DELETE', `/api/clipboard/${c.id}`); removeAnimated(cl, loadClips); } catch (x) { fail(x); } } },
        ]);
      }
      return;
    }
    if (e.target.closest('[data-clearall]')) { if (!(await confirmSheet('Alles op het klembord wissen? Vastgezette items blijven.', { ok: 'Wissen', danger: true }))) return; try { await api('DELETE', '/api/clipboard'); loadClips(); } catch (x) { fail(x); } return; }
    const fr = e.target.closest('[data-fid]');
    if (fr) {
      const f = files.find((x) => x.id === fr.dataset.fid); if (!f) return;
      if (e.target.closest('[data-fview]')) { view(f); return; }
      if (e.target.closest('[data-fprint]')) { printFile(f); return; }
      if (e.target.closest('[data-flink]')) { shareLink(f); return; }
      const m = e.target.closest('[data-fmenu]');
      if (m) menu(m, [
        ...(f.view ? [{ label: 'Bekijken', icon: 'eye', onClick: () => view(f) }, { label: 'Openen in nieuw tabblad', icon: 'ext', onClick: () => window.open(`/api/shares/${f.id}/view`, '_blank', 'noopener') }] : []),
        { label: 'Downloaden', icon: 'download', onClick: () => { location.href = `/api/shares/${f.id}/download`; } },
        ...(f.printable ? [{ label: 'Afdrukken', icon: 'printer', onClick: () => printFile(f) }] : []),
        '-',
        { label: 'Link delen', icon: 'link', onClick: () => shareLink(f) },
        { label: `Gezien: ${f.views || 0}× bekeken, ${f.downloads || 0}× gedownload`, icon: 'eye', onClick: () => {} },
        { label: 'Link kopiëren', icon: 'copy', onClick: () => copyText(fullUrl(f), 'Link gekopieerd') },
        { label: 'Downloadpagina bekijken', icon: 'globe', onClick: () => window.open(f.url, '_blank', 'noopener') },
        { label: 'Hernoemen', icon: 'edit', onClick: async () => { const n = await prompt('Nieuwe naam', { value: f.name, ok: 'Hernoemen' }); if (!n || n === f.name) return; try { await api('PUT', `/api/shares/${f.id}`, { name: n }); loadFiles(); } catch (x) { fail(x); } } },
        { label: 'Langer laten werken', icon: 'clock', onClick: async () => { const h = await choose('Link werkt nog…', EXPIRY.map(([v, l]) => ({ label: l, value: v }))); if (!h) return; try { await api('PUT', `/api/shares/${f.id}`, { hours: h }); toast('Verlengd'); loadFiles(); } catch (x) { fail(x); } } },
        { label: f.maxDownloads ? `Max. downloads: ${f.maxDownloads}` : 'Max. aantal downloads', icon: 'download', onClick: async () => { const v = await choose('Hoe vaak mag hij gedownload worden?', [[0, 'Onbeperkt'], [1, '1 keer'], [3, '3 keer'], [5, '5 keer'], [10, '10 keer']].map(([value, label]) => ({ label, value: String(value) }))); if (v == null) return; try { await api('PUT', `/api/shares/${f.id}`, { maxDownloads: Number(v) }); loadFiles(); } catch (x) { fail(x); } } },
        { label: 'Nieuwe link maken (oude werkt niet meer)', icon: 'refresh', onClick: async () => { if (!(await confirmSheet('De oude link stopt meteen met werken. Wie hem al heeft, kan het bestand niet meer openen.', { title: 'Nieuwe link maken?', ok: 'Nieuwe link' }))) return; try { const n = await api('PUT', `/api/shares/${f.id}`, { newLink: true }); await loadFiles(); copyText(fullUrl(n), 'Nieuwe link gekopieerd'); } catch (x) { fail(x); } } },
        '-', { label: 'Nu stoppen en verwijderen', icon: 'trash', danger: true, onClick: async () => { try { await api('DELETE', `/api/shares/${f.id}`); removeAnimated(fr, loadFiles); toast('Link werkt niet meer'); } catch (x) { fail(x); } } },
      ]);
    }
  });

  await Promise.all([loadClips(), loadFiles()]);
  if (!isMobile() && !ctx.query.tab) txt.focus({ preventScroll: true });
  const unsubs = [Live.on('clipboard', debounce(loadClips, 150)), Live.on('shares', debounce(loadFiles, 200))];
  const tick = setInterval(drawFiles, 60e3);
  return () => { unsubs.forEach((u) => u()); clearInterval(tick); };
}
