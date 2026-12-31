# yacin — Yet Another Cyber Incident News

PWA che aggrega notizie su incidenti informatici nel mondo, le normalizza in un modello unico, ne stima la gravità (1–5) e le mostra in lista, su mappa e su globo 3D, con alert per ogni nuovo incidente.

Licenza: GNU GPL v3 o successiva (`GPL-3.0-or-later`), vedi `LICENSE`.

## Architettura

- **Con backend (consigliato):** un workflow di GitHub Actions ogni 15 minuti interroga le fonti, mantiene l'archivio nel ramo `data`, opzionalmente arricchisce i nuovi incidenti con Claude e invia alert via ntfy, e pubblica su GitHub Pages la PWA insieme a `data/recent.json` e `data/incidents.json`. Tutti i dispositivi vedono lo stesso archivio. Guida: **[DEPLOY.md](DEPLOY.md)**.
- **Senza backend:** la PWA interroga da sola le fonti elencate sotto, con un archivio separato per ogni dispositivo. È anche la modalità di riserva quando il backend non risponde.

- **Archivio storico permanente:** ogni incidente raccolto resta nel ramo `history` (NDJSON mensile) e viene pubblicato in formato colonnare e CSV. L'app **storico** (`storico/`) ne fa grafici, mappe, confronti e approfondimenti. Formato: **[DATI.md](DATI.md)**.

## Fonti

| Fonte | Contenuto | Accesso dal browser |
|---|---|---|
| ransomware.live API v2 `/recentvictims` | rivendicazioni sui leak site (vittima, gruppo, paese, settore) | nessun CORS → passa da un proxy configurabile (predefinito `api.allorigins.win`) |
| Have I Been Pwned `/api/v3/breaches` | violazioni di dati catalogate (account, tipi di dati) | CORS nativo, senza chiave |
| GDELT DOC 2.0 | stampa mondiale (EN + IT), ultimi 3 giorni | JSONP (nessun CORS); max 1 richiesta ogni 5 s |
| Cyberwatch di Casualtek (`cyberattacks.json`) | attacchi riportati dai media in tutto il mondo, verificati a mano, con paese e sintesi | GitHub raw (CORS); ~4 MB, quindi letto dal backend. Licenza **CC BY-NC 4.0** |
| ransomNews, progetto RedACT (`api/v1/anno/AAAA.json`, `press.json`) | rivendicazioni contro organizzazioni **italiane** dal 2020 e incidenti riportati dalla stampa, con **provincia e regione** | CORS aperto, senza chiave. Dati liberi, **citare la fonte** ransomNews (<https://ransomnews.online/>) |
| Feed RSS (BleepingComputer, The Hacker News, The Record, DataBreaches.net, Security Affairs, Red Hot Cyber; altri aggiungibili) | notizie specializzate | via `api.rss2json.com` (CORS) |

Gli articoli che non descrivono un incidente (offerte, guide, recensioni…) vengono scartati. La stessa notizia da più testate viene unita in un solo incidente con più fonti (somiglianza dei titoli), e conta come conferma nella gravità.

ransomware.live e ransomNews seguono gli stessi leak site: una rivendicazione presente in entrambe diventa un solo incidente (stesso gruppo, stessa vittima per nome o dominio, date entro 10 giorni), che prende da ransomNews provincia e regione. Le notizie di stampa di ransomNews si uniscono allo stesso modo alle rivendicazioni e a Cyberwatch (entro 45 giorni). I casi di ransomNews più vecchi di 7 giorni entrano in elenco senza alert.

Test: `node --test`.

## Modello unificato

`id, source, title, summary, url, date, attackDate, country (ISO2), countryHow, province, region, sector, actor, victim, site, dataGb, confirmed, type, severity, reasons[], sources[]`

`province`, `region`, `site`, `dataGb` e `confirmed` ci sono solo per gli incidenti noti a ransomNews.

Tipi: ransomware/estorsione, violazione di dati, DDoS/interruzione, spionaggio/APT, supply chain, wiper/sabotaggio, sfruttamento vulnerabilità, malware/phishing, altro.

## Gravità

Base per tipo (wiper 4; ransomware, spionaggio, supply chain 3; gli altri 2), poi +1 per ciascuno: settore critico o pubblico, segnali di larga scala o fermo dei servizi, zero-day o attore statale, dati sensibili, 3+ fonti; per HIBP +1/+2 in base agli account. −1 se la vittima non è identificata. Ogni scheda mostra le regole applicate.

## Viste

Lista, Mappa (Leaflet; basemap libere senza chiave: OpenStreetMap, anche in versione scura via filtro CSS, OSM Humanitarian, OpenTopoMap), Globo 3D (globe.gl), Fonti/impostazioni. I filtri (gravità, testo, tipo, fonte, periodo, paese) e la scheda di dettaglio sono gli stessi in tutte le viste; cliccando un paese su mappa o globo si apre l'elenco dei suoi incidenti e si può filtrare l'intera app su quel paese.

## Alert

- App aperta (anche in secondo piano): controllo ogni N minuti (predefinito 10), notifica per ogni nuovo incidente sopra la soglia scelta, vibrazione per Alto/Critico, badge sull'icona.
- App chiusa: solo con PWA installata su Chrome/Edge (Android o desktop) tramite Periodic Background Sync; la frequenza la decide il browser (tipicamente ore) e GDELT non viene interrogato in background.
- iOS e Firefox non supportano l'aggiornamento periodico in background.
- Con il backend su GitHub Actions: notifiche ad app chiusa tramite **ntfy**, con ritardo massimo di circa 15–20 minuti (vedi DEPLOY.md).

Al primo avvio lo storico non genera notifiche.

## Pubblicazione

Vedi **[DEPLOY.md](DEPLOY.md)**. Senza backend basta servire i file statici via HTTPS (GitHub Pages, oppure `python3 -m http.server` in locale).

## Dipendenze dei servizi terzi

Il proxy CORS e il convertitore RSS sono servizi pubblici gratuiti di terzi: vedono quali URL vengono richiesti e possono avere limiti o interruzioni. Entrambi sono sostituibili in Impostazioni con un endpoint proprio (es. un Cloudflare Worker di poche righe) usando `{url}` come segnaposto. I dati di ransomware.live sono rivendicazioni dei gruppi criminali, non verificate.

## File

`index.html`, `style.css`, `app.js` (interfaccia), `core.js` (sorgenti, normalizzazione, gravità, IndexedDB; condiviso con service worker e collector), `scripts/collect.cjs` (collector Node per Actions), `scripts/history.cjs` (archivio storico), `storico/` (PWA di analisi: Observable Plot, d3, topojson), `.github/workflows/collect.yml`, `sw.js`, `manifest.webmanifest`, `countries.json` (centroidi e nomi IT/EN da `world-countries`, ODbL), `icons/`.
