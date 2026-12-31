# yacin — archivio storico: formato dei dati

L'archivio storico conserva **per sempre** ogni incidente raccolto. Il workflow di GitHub Actions lo aggiorna a ogni esecuzione e lo pubblica su GitHub Pages in formati pensati per i grafici con filtri.

## Perché questi formati

| Esigenza | Scelta | Motivo |
|---|---|---|
| Database permanente, aggiornabile | **NDJSON** mensile nel ramo `history` | Una riga per incidente: aggiornamenti per *upsert*, differenze leggibili in git, nessun motore da installare. |
| Grafici e filtri nel browser | **Tabelle colonnari JSON** per anno, con dizionari | Lo stesso principio di Parquet (colonne + codifica a dizionario) senza WebAssembly: ~30 byte per incidente, filtri in memoria in pochi millisecondi anche su telefono. |
| Testi (titoli, sintesi, URL) | **JSON per mese**, caricati su richiesta | Servono solo per l'elenco, la ricerca e il dettaglio: non pesano sui grafici. |
| Excel, pandas, R, Power BI | **CSV** UTF-8 (con BOM), per mese e completo | Formato universale, separatore virgola, date ISO 8601 UTC. |

Parquet + DuckDB-WASM o SQLite servono quando i record diventano centinaia di migliaia. Al ritmo attuale (circa 15–20 mila incidenti all'anno) richiederebbero di scaricare diversi MB di motore in più a ogni dispositivo, senza vantaggi. Se un giorno servisse, l'NDJSON si converte in Parquet con una riga di DuckDB:
`COPY (SELECT * FROM read_json_auto('history/*.ndjson')) TO 'yacin.parquet';`

## Dove si trovano

| Percorso | Contenuto |
|---|---|
| ramo `history`, `history/AAAA-MM.ndjson` | database canonico (non modificare a mano) |
| Pages `data/history/index.json` | manifest: anni, mesi, conteggi, data di generazione, etichette |
| Pages `data/history/facts-AAAA.json` | dimensioni dell'anno, formato colonnare |
| Pages `data/history/AAAA-MM.docs.json` | testi del mese, allineati per riga |
| Pages `data/history/AAAA-MM.csv` | tabella del mese |
| Pages `data/history/yacin-history.csv` | tutto l'archivio in un CSV |

Esempio: `https://<utente>.github.io/yacin/data/history/yacin-history.csv`

## Record canonico (NDJSON)

```json
{"id":"rw-1x2y3z","source":"ransomware","date":1764835200000,"attackDate":1764800000000,
 "title":"Acme SpA — rivendicato da akira","summary":"…","url":"https://…",
 "country":"IT","countryHow":"fonte","sector":"Manufacturing","actor":"akira","victim":"Acme SpA",
 "type":"ransomware","severity":4,"sevRule":3,"pwnCount":0,"unverified":false,
 "sources":[{"name":"ransomware.live","url":"https://…"}],
 "ai":{"model":"claude-haiku-5-5","severity":4,"type":"ransomware","country":"IT","reason":"…","summary_it":"…"},
 "seen":1764836000000,"updated":1764900000000}
```

| Campo | Significato |
|---|---|
| `id` | identificativo stabile (prefisso della fonte + hash) |
| `source` | `ransomware`, `hibp`, `cyberwatch`, `gdelt`, `rss`, `ransomnews` |
| `date` | pubblicazione o scoperta (ms UTC); decide il mese del file |
| `attackDate` | data dell'attacco, se la fonte la indica |
| `country` | ISO 3166-1 alpha-2 della vittima; `countryHow`: `fonte`, `testo`, `paese della testata`, `analisi AI` |
| `type` | `ransomware`, `breach`, `ddos`, `espionage`, `supply`, `destructive`, `exploit`, `malware`, `other` |
| `severity` | gravità usata (1–5: Informativo, Basso, Medio, Alto, Critico): quella di Claude se presente, altrimenti quella delle regole |
| `sevRule` | gravità calcolata con le regole, sempre presente |
| `pwnCount` | account coinvolti (solo Have I Been Pwned) |
| `unverified` | rivendicazione senza vittima identificata o violazione non verificata |
| `province`, `region` | provincia e regione italiane della vittima (solo ransomNews; assenti altrove) |
| `site` | dominio della vittima, se la fonte lo indica |
| `dataGb` | GB di dati pubblicati dal gruppo (solo ransomNews) |
| `confirmed` | `true` se l'incidente è stato confermato pubblicamente (sezione stampa di ransomNews) |
| `sources` | testate e pagine che riportano l'incidente (max 12) |
| `seen` / `updated` | prima raccolta e ultimo aggiornamento del record |

Regole di aggiornamento: un record non si cancella mai. Le fonti si sommano, e un dato noto (paese, valutazione AI, sintesi) non viene perso se una raccolta successiva è più povera. Lo stesso attacco visto da ransomware.live, ransomNews o Cyberwatch resta un solo record, con l'`id` della prima fonte che lo ha portato. Se una scrittura ridurrebbe il numero di record, il workflow si ferma senza salvare.

## Tabella colonnare (`facts-AAAA.json`)

```json
{"v":1,"year":"2026","n":1234,
 "dicts":{"source":["cyberwatch","ransomware"],"type":["ransomware","breach"],"country":["IT","US"],
          "actor":["","akira"],"sector":["","Healthcare"],"outlet":["…"],"month":["2026-01","2026-02"]},
 "cols":{"day":[20454,…],"sev":[4,…],"sevRule":[3,…],"type":[0,…],"source":[1,…],"country":[0,…],
         "actor":[1,…],"sector":[1,…],"outlet":[0,…],"nsrc":[1,…],"pwn":[0,…],"ai":[1,…],"unv":[0,…],
         "month":[0,…],"row":[17,…]}}
```

- Ogni colonna ha `n` valori. Le colonne testuali contengono l'indice nel dizionario corrispondente.
- `region` e `province` hanno anche loro un dizionario; il valore vuoto indica che il dato manca.
- `day` = giorni dal 1970-01-01 UTC (`new Date(day * 86400000)`).
- `month` + `row` puntano alla riga del file `AAAA-MM.docs.json` con titolo, vittima, URL e sintesi.

Lettura in Python:

```python
import json, pandas as pd
f = json.load(open('facts-2026.json'))
df = pd.DataFrame(f['cols'])
for k, d in f['dicts'].items():
    if k in df: df[k] = df[k].map(lambda i: d[i])
df['date'] = pd.to_datetime(df['day'], unit='D')
```

## Limiti da tenere presenti nei confronti

- **Copertura diversa per fonte.** Cyberwatch dal 2022 e Have I Been Pwned dal 2007 entrano interi, ransomNews (solo Italia) dal 2020; ransomware.live, GDELT e le testate solo da quando il workflow è attivo. Per questo l'app storico confronta i periodi **a parità di fonti** e segna sul grafico dove entra una fonte nuova.
- **Date di pubblicazione, non di attacco.** Per HIBP è la data di inserimento nel catalogo; `attackDate` porta la data della violazione, quando nota.
- **Rivendicazioni non verificate** (ransomware.live) e gravità stimata automaticamente.
- **Licenze.** Dati Cyberwatch CC BY-NC 4.0 (uso non commerciale, con attribuzione); ransomNews: dati liberi, citare la fonte (ransomnews.online); le altre fonti secondo le rispettive condizioni.
