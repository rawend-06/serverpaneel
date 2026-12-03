# Rawendpaneel – hoe het in elkaar zit (plan v2)

Dit document beschrijft de opbouw van het paneel en de afspraken voor nieuwe code. De gebruikershandleiding staat in
[LEESMIJ.md](LEESMIJ.md).

## Opbouw

| Deel | Waar | Wat |
|---|---|---|
| Server | `app/server.js` | Express: inloggen, sessies, sites (uploaden, bouwen, Caddy, backups), live-updates (SSE `/api/live`), jobs |
| Metingen | `app/metrics.js` | Processor, geheugen, temperatuur, schijven, netwerk. Elke seconde (1 uur), elke minuut (24 uur), elk kwartier (7 dagen). 24 uur en 7 dagen worden bewaard in `data/metrics-history.json` |
| Modules | `app/lib/*.js` | Eén module per onderwerp, elk met `routes(app)`: `calendar`, `personal`, `notify`, `servertools`, `security`, `terminal`, `files`, `hosttools`, `apps`, `databases`, `search`, `network`, `printer`, `maint` |
| Protocollen | `app/lib/ipp.js`, `app/lib/snmp.js` | Klein IPP- en SNMP-programma zonder extra pakketten (printer en CUPS) |
| Frontend | `app/public/js` | ES-modules zonder build. `main.js` (opstarten, menu, router), `core.js` (hulpjes), `live.js` (SSE), `notifs.js` (meldingen), `charts.js` (grafieken), `print.js` (afdrukken vanuit andere pagina's) |
| Pagina's | `app/public/js/pages/*.js` | Eén module per route (`#/agenda` → `agenda.js`). De default-export krijgt `(root, ctx)` en geeft een opruimfunctie terug (of `{ cleanup, update }`) |
| Ontwerp | `app/public/css/app.css` | Eén ontwerpsysteem met CSS-variabelen (zie hieronder) |
| PWA | `app/public/sw.js`, `manifest.webmanifest` | Werkt offline met de laatst bekende gegevens, pushmeldingen, en *Delen → Rawendpaneel* (share target) |
| Printerdienst | `printer/` | Aparte container: CUPS + LibreOffice + poppler + libheif, scripts `rp-setup` (driver kiezen) en `rp-convert` (naar PDF + voorbeeld) |
| Demo | `start-demo.cmd` | Alles in `demo-data/`; Docker, server, printer en metingen worden nagebootst |

## Ontwerpsysteem (app.css)

- **Kleuren**: indigo `#6366F1` (hoofdkleur), lichtblauw `#38BDF8` (accent). Status: groen (`--ok`), oranje (`--warn`),
  rood (`--bad`). Licht en donker via dezelfde variabelen (`--bg`, `--card`, `--card-2`, `--text`, `--muted`, `--faint`,
  `--line`, …). Vaste kleur per meting: `--c-cpu`, `--c-mem`, `--c-temp`, `--c-disk`, `--c-down`, `--c-up`.
- **Afstanden**: `--s1` … `--s6` = 4, 8, 12, 16, 24, 32 px. **Hoeken**: `--r-xs` … `--r-xl` = 6, 8, 12, 16, 20 px.
- **Letters**: `--fs-xs` 11, `--fs-sm` 12, `--fs-base` 13,5 (gsm 14), `--fs-md` 14,5, `--fs-lg` 16, `--fs-xl` 20 px.
- **Bediening**: `--h-sm` 30, `--h-md` 36, `--h-lg` 44 px; op de gsm minstens 44 px (`--tap`).
- **Beweging**: `--d1` 150 ms, `--d2` 220 ms, `--d3` 300 ms, enkel `transform` en `opacity`; alles uit bij
  `prefers-reduced-motion`.
- **Bouwstenen**: `.card` (`.flex` met `.body` die zelf scrolt), `.card-head`, `.btn` (`.pri`, `.ghost`, `.sm`, `.lg`,
  `.icon`), `.iconbtn`, `.seg`, `.tabs`, `.chip`, `.pill`, `.tag`, `.grp .rw` (lijst zoals iOS-instellingen), `.field`,
  `.note`, `.errbox`, `.empty`, `.skel` (laadskelet), `.kvs` (kleine waarde-tegels), `.meter`.

## Indeling: pagina's passen op het scherm

- Laptop: zijbalk links (`.side`, op tablets enkel iconen), de pagina in `#page.main`. Gsm: onderste balk (`.bnav`) en
  een plusknop (`.fab`).
- `html` en `body` scrollen nooit (`overflow: hidden`, `overscroll-behavior: none`): geen rubberband, geen horizontale
  balk. Enkel `#page` of een vak in de pagina scrolt.
- Een pagina kiest zelf met `ctx.layout(modus, klasse)`:
  - `'all'`: past altijd op het scherm (agenda, terminal) – lijsten scrollen binnen hun eigen vak;
  - `'desk'`: past op laptop, op de gsm mag de pagina scrollen (met een kop die blijft staan);
  - `''`: de pagina scrolt (de kop blijft staan).
- Binnen een passende pagina: een kolom met `.fill` vult de rest; kaarten met `.card.flex` + `.body` scrollen zelf.

## Live en meldingen

- SSE-events: `stats`, `containers`, `sites`, `agenda`, `notes`, `countdowns`, `clipboard`, `shares`, `notifications`,
  `settings`, `speedtest`, `opencloud`, `printer`, `maint`.
- Meldingen (`lib/notify.js`): `GET /api/notifications`, `POST /api/notifications/read` (`ids` of alles),
  `DELETE /api/notifications/:id` (één weg), `DELETE /api/notifications` (alles). Bewaard op de server, dus overal
  hetzelfde. Gelezen meldingen verdwijnen na 7 dagen, alle na 30 dagen, maximum 120.

## Terminal (plakken en kopiëren)

xterm.js maakte van `Ctrl V` het stuurteken `^V` en hield de toets tegen, zodat de browser nooit plakte. Nu laat een
`attachCustomKeyEventHandler` `Ctrl V`, `Ctrl Shift V` en `Shift Insert` door naar de browser: die plakt in het
verborgen tekstvak van xterm en xterm stuurt het als *bracketed paste* (zodra de shell daarom vraagt, zoals bash).
`Ctrl C` kopieert als er een selectie is, anders gaat `^C` naar de shell. De knop *Plakken* gebruikt de Clipboard API
waar die mag (https/localhost) en valt anders terug op een klein venster met een gewoon plak-event (werkt ook op
`http://192.168.x.x:3000`).

## Serverpagina

- Grafieken (`charts.js`): monotone curves, kleurverloop, eenheid in de titel, huidige waarde groot, gem./hoogste/laagste,
  waarschuwingsgrenzen (lijn wordt oranje/rood boven de grens), tooltip met datum en uur, pijltjes en vegen.
- Netwerk (`lib/network.js`): `GET /api/network/status` (kaart, kabel, linksnelheid, IP, gateway, DNS, ping en
  pakketverlies, verkeer vandaag/maand, diensten en poorten), `GET /api/network/domains` (DNS → publiek IP,
  https-certificaat, poort 80/443 via het publiek IP).
- Onderhoud (`lib/maint.js`): gezondheidscheck (`/api/maint/health`), updates (`/api/maint/updates/check|install`,
  installeren loopt met `nohup` op de server zelf zodat het een Docker-update overleeft), opruimen
  (`GET/POST /api/maint/cleanup`), logs (`/api/maint/logs`), live uitvoer via `/api/maint/jobs/:id`.

## Printer

- `lib/printer.js` praat via IPP met CUPS (`http://serverpaneel-printer:631/printers/xerox`) voor afdrukken, wachtrij
  en annuleren, en rechtstreeks met de printer (IPP + SNMP) voor status, toner, drum en paginateller.
- Documenten: `POST /api/printer/docs` (upload, max 50 MB), `POST /api/printer/docs/text` (HTML van notities, klembord,
  morgen klaarleggen), `GET /api/printer/docs/:id`, voorbeeld via `/page/:n` en `/file`. Omzetten gebeurt één voor één.
- Afdrukken: `POST /api/printer/print`, wachtrij `GET /api/printer/jobs`, `…/cancel`, `…/reprint`, `POST /api/printer/testpage`,
  `POST /api/printer/restart`. Instellingen en installatie: `/api/printer/settings`, `/test`, `/install`, `/setup`.
- Share target: de service worker vangt `POST /share-target` op, bewaart de bestanden even in Cache Storage en opent
  `#/printer?gedeeld=1`. Lukt dat niet (eerste keer), dan neemt de server het over.
- Demo: een nagebootste WorkCentre 3325 (status, toner 12%, drum 64%, wachtrij die echt "afdrukt").

## Wat er vóór deze versie lelijk, onduidelijk of kapot was (en wat ermee gebeurde)

Vastgesteld in de demo op gsm (390×844) en laptop (1440×900), licht en donker. Screenshots: `screenshots/voor` en `screenshots/na`.

| Probleem | Opgelost door |
|---|---|
| CSS in 4 lagen die elkaar overschreven (v1, "compact", 2.0, 3.0), met tegenstrijdige maten en dubbele regels | `app.css` volledig herschreven: één ontwerpsysteem met variabelen |
| Kleuren blauw (#1F5EFF) en koraal in plaats van indigo en lichtblauw | Indigo #6366F1 en lichtblauw #38BDF8 overal; groen/oranje/rood enkel voor status |
| Laptop: menubalk bovenaan, de helft van de pagina's verstopt achter "Meer" | Zijbalk met drie groepen; op tablets enkel iconen |
| Pagina's scrolden als geheel: Server (2543 px te lang op gsm, 1490 op laptop), Netwerk, Onderhoud, Containers; de agenda scrolde de hele pagina | Elke pagina past op het scherm; lijsten, logs en grafieken scrollen in hun eigen vak; koppen en tabbladen blijven staan |
| Lege vlakken tijdens het laden (agenda helemaal leeg, terminal "Laden…", overzicht "Je server wordt uitgelezen…") | Laadskeletten en duidelijke foutmeldingen met "Opnieuw proberen" |
| Terminal: Ctrl+V gaf `^V`, de Plakken-knop werkte niet via http, geen kopiëren met Ctrl+C | Zie "Terminal" hierboven; toetsenbalk met Plakken en Kopiëren op de gsm |
| Grafieken: enkel 15 min / 1 uur / 24 uur, hoekige lijnen, geen eenheid of huidige waarde, geen waarschuwingskleur | 5 min / 1 uur / 24 uur / 7 dagen, vloeiend, eenheid + huidige waarde, oranje/rood boven de grens |
| Netwerk: een snelheidsmeter en een lijst toestellen, geen gateway, DNS, ping, pakketverlies, domeinen of poorten | Tabblad Netwerk met kaarten en statuskleurtjes |
| Onderhoud: enkel opruimen (zonder keuze), snelheidstest, OpenCloud en herstarten | Gezondheidscheck, updates met live uitvoer, opruimen met keuze en grootte, logs, herstarten met dubbele bevestiging |
| Meldingen op het overzicht konden niet weg | Kruisje, vegen, "Alles gelezen", "Alles wissen", bewaard op de server, vanzelf opgeruimd |
| Datums soms als "18 sep 2026" | Overal 18/09/2026 |
| Snelkoppeling in de app-installatie naar een pagina die niet bestaat (`#/uitgaven`) | Vervangen door "Afdrukken" |
| Geen printer | Nieuwe pagina Printer met CUPS |

## Regels voor nieuwe code

- Alles in het Nederlands (Vlaams), datums `14/10/2026`, uren `14:30`.
- Geen wachtwoorden, IP-adressen of eigen domeinen in de code: alles via Instellingen of `.env`
  (de pre-commit-hook in `.githooks/` controleert dit).
- Elke functie moet ook in de demo werken (naboots wat er lokaal niet is).
- Nieuwe pagina: `ctx.layout(...)`, een `.top` met `h1`, laadskeletten (`skel()`), `emptyState()` en `errorBox()`.
