/* Instellingen → Printer: IP-adres, admin-login van de printer (versleuteld bewaard), verbinding testen, printerdienst installeren. */
import { $, esc, icon, api, toast, fail, errorBox } from '../core.js';

const DRV = { everywhere: 'IPP Everywhere', driverless: 'Driverless (AirPrint)', ps: 'PostScript', pcl: 'PCL 6' };

export async function printerSettings(b) {
  const [c, st] = await Promise.all([api('GET', '/api/printer/settings'), api('GET', '/api/printer/status').catch(() => null)]);
  const running = st && (st.demo || st.installed === true);
  b.innerHTML = `
    <div class="sec-title">Printer</div>
    <div class="grp">
      <div class="rw">${icon('printer')}<span class="grow">IP-adres<br><small class="faint">Geef de printer een vast IP in je modem</small></span><div class="v"><input data-ip value="${esc(c.ip)}" placeholder="bv. 192.168.50.18" inputmode="decimal" autocomplete="off" spellcheck="false" style="width:170px"></div></div>
      <div class="rw">${icon('users')}<span class="grow">Admin-gebruiker<br><small class="faint">Enkel nodig als de printer om een login vraagt</small></span><div class="v"><input data-user value="${esc(c.adminUser)}" placeholder="admin" autocomplete="off" spellcheck="false" style="width:170px"></div></div>
      <div class="rw">${icon('key')}<span class="grow">Admin-wachtwoord<br><small class="faint">${c.hasPass ? 'Ingesteld · versleuteld bewaard op je server' : 'Niet ingesteld'}</small></span><div class="v"><input data-pass type="password" placeholder="${c.hasPass ? '•••••••• (ongewijzigd)' : 'wachtwoord'}" autocomplete="new-password" style="width:170px"></div></div>
      <div class="rw">${icon('activity')}<span class="grow">SNMP-community<br><small class="faint">Voor toner, drum en paginateller (meestal "public")</small></span><div class="v"><input data-comm value="${esc(c.community)}" autocomplete="off" spellcheck="false" style="width:120px"></div></div>
      <div class="rw">${icon('trash')}<span class="grow">Bestanden wissen na het afdrukken<br><small class="faint">Tot dan kan je nog "opnieuw afdrukken"</small></span><div class="v"><select data-keep>${[[0, 'meteen'], [15, 'na 15 minuten'], [60, 'na 1 uur'], [240, 'na 4 uur']].map(([v, l]) => `<option value="${v}" ${Number(c.keepMin) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
    </div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn pri" data-save>${icon('tick', 'sm')}Bewaren</button><button class="btn" data-test>${icon('wifi', 'sm')}Verbinding testen</button>${c.hasPass ? `<button class="btn ghost danger" data-clearpass>${icon('x', 'sm')}Wachtwoord wissen</button>` : ''}</div>
    <div data-testres style="margin-top:10px"></div>
    <div class="sec-title">Printerdienst (CUPS)</div>
    <div class="grp">
      <div class="rw">${icon('box')}<span class="grow">Status<br><small class="faint">${!st ? 'onbekend' : st.demo ? 'Demo: nagebootste printer' : st.installed === true ? 'Draait in de container serverpaneel-printer' : st.installed === 'stopped' ? 'Geïnstalleerd maar gestopt' : 'Nog niet geïnstalleerd (eenmalig, 5 à 10 minuten)'}</small></span><span class="v">${running ? '<span class="pill ok">draait</span>' : '<span class="pill warn">niet actief</span>'}</span></div>
      <div class="rw">${icon('wrench')}<span class="grow">Driver<br><small class="faint">${esc(c.driverNote || 'Wordt gekozen als je de printer instelt: eerst driverless (IPP Everywhere of AirPrint), anders PostScript of PCL 6.')}</small></span><span class="v">${esc(DRV[c.driver] || '–')}</span></div>
    </div>
    <div class="row" style="gap:8px;flex-wrap:wrap">${st && !st.demo && st.installed !== true ? `<button class="btn pri" data-install>${icon('download', 'sm')}Printerdienst installeren</button>` : ''}<button class="btn" data-setup ${c.ip && running ? '' : 'disabled'}>${icon('refresh', 'sm')}Printer (opnieuw) instellen</button><a class="btn ghost" href="#/printer">${icon('printer', 'sm')}Naar de printer</a></div>
    <pre class="log hidden" data-tlog style="margin-top:10px;max-height:260px"></pre>
    <p class="small muted" style="margin-top:12px;line-height:1.6">Afdrukken gaat via CUPS op je server, dus ook buiten thuis. Word, Excel en PowerPoint worden op de server omgezet naar PDF (één tegelijk, zodat de server niet overbelast raakt). Bestanden worden na het afdrukken gewist.</p>`;
  const vals = () => ({ ip: $('[data-ip]', b).value.trim(), adminUser: $('[data-user]', b).value.trim(), adminPass: $('[data-pass]', b).value, community: $('[data-comm]', b).value.trim(), keepMin: Number($('[data-keep]', b).value) });
  const follow = (id) => {
    const log = $('[data-tlog]', b); log.classList.remove('hidden'); log.textContent = 'Bezig…';
    const tick = async () => {
      let j; try { j = await api('GET', `/api/printer/tasks/${id}`); } catch { return; }
      log.textContent = j.log; log.scrollTop = log.scrollHeight;
      if (j.status === 'running' && b.isConnected) { setTimeout(tick, 1000); return; }
      toast(j.status === 'ok' ? 'Printer is klaar om af te drukken' : (j.error || 'Mislukt'), j.status === 'ok' ? { icon: 'printer' } : { err: true });
      if (j.status === 'ok' && b.isConnected) setTimeout(() => printerSettings(b), 1200);
    };
    tick();
  };
  $('[data-save]', b).onclick = async () => { try { const r = await api('POST', '/api/printer/settings', vals()); toast('Bewaard', { icon: 'tick' }); $('[data-pass]', b).value = ''; if (r.task) follow(r.task); else setTimeout(() => printerSettings(b), 300); } catch (e) { fail(e); } };
  $('[data-test]', b).onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; const out = $('[data-testres]', b); out.innerHTML = '<div class="row muted small"><span class="spinner"></span>Printer zoeken…</div>';
    try { const r = await api('POST', '/api/printer/test', { ip: vals().ip }); out.innerHTML = `<div class="note ${r.ok ? 'ok' : 'b'}">${icon(r.ok ? 'check' : 'alert')}<span>${esc(r.text)}${r.formats && r.formats.length ? `<br><small class="muted">Formaten: ${esc(r.formats.join(', '))}</small>` : ''}</span></div>`; } catch (x) { out.innerHTML = errorBox('Test mislukt', x.message); }
    btn.disabled = false;
  };
  const cp = $('[data-clearpass]', b); if (cp) cp.onclick = async () => { try { await api('POST', '/api/printer/settings', { clearPass: true }); toast('Wachtwoord gewist'); printerSettings(b); } catch (e) { fail(e); } };
  const inst = $('[data-install]', b); if (inst) inst.onclick = async () => { try { await api('POST', '/api/printer/settings', vals()); const r = await api('POST', '/api/printer/install'); follow(r.task); } catch (e) { fail(e); } };
  $('[data-setup]', b).onclick = async () => { try { await api('POST', '/api/printer/settings', vals()); const r = await api('POST', '/api/printer/setup'); follow(r.task); } catch (e) { fail(e); } };
}
