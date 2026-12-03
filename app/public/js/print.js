/* Afdrukken vanuit Notities, het gedeelde klembord en Morgen klaarleggen: de server maakt er een nette A4 van
   en je komt op de printerpagina met het document klaar (voorbeeld + opties). */
import { api, fail, toast, esc, md } from './core.js';

// markdown → afdrukbare HTML (afvinkvakjes als ☐ / ☑, geen iconen)
export function printableMd(src) {
  return md(src || '')
    .replace(/<span class="cb on">[\s\S]*?<\/svg><\/span>/g, '☑ ')
    .replace(/<span class="cb ">[\s\S]*?<\/svg><\/span>/g, '☐ ')
    .replace(/<a [^>]*>([^<]*)<\/a>/g, '$1');
}
export const textToHtml = (t) => `<p>${esc(t || '').replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;
export async function printHtml(title, html) {
  try {
    toast('Wordt klaargemaakt om af te drukken…', { icon: 'printer', ms: 1800 });
    const d = await api('POST', '/api/printer/docs/text', { title: title || 'Document', html });
    location.hash = `#/printer?doc=${d.id}`;
  } catch (e) { fail(e); }
}
