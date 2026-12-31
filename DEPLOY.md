# yacin — guida al deploy (GitHub Pages + GitHub Actions)

Questa guida porta online yacin con il backend: un workflow di GitHub Actions che ogni 15 minuti interroga le fonti, unisce i dati all'archivio, opzionalmente li arricchisce con Claude e invia gli alert su ntfy, e pubblica PWA e dati su GitHub Pages.

Tempo stimato: 20–30 minuti. Costo: 0 €, più qualche centesimo al mese se attivi Claude.

---

## 0. Cosa ti serve

- Un account GitHub.
- Git installato in locale, oppure il caricamento dei file dal sito di GitHub.
- Facoltativo: l'app **ntfy** sul telefono, per gli alert ad app chiusa ([Play Store](https://play.google.com/store/apps/details?id=io.heckel.ntfy), [F-Droid](https://f-droid.org/packages/io.heckel.ntfy/), App Store).
- Facoltativo: una chiave API di Anthropic ([console](https://platform.claude.com/)), per l'arricchimento con Claude.

## 1. Crea il repository

1. Su GitHub: **New repository** → nome, ad esempio `yacin` → visibilità **Public**.
   GitHub Actions è gratuito solo sui repository pubblici: con un repository privato consumi i minuti del piano, e il workflow ogni 15 minuti li esaurisce.
2. Non aggiungere README o licenza: sono già nel pacchetto.

## 2. Carica i file

Dalla cartella decompressa di `yacin.zip`:

```bash
cd yacin
git init -b main
git add .
git commit -m "yacin: prima versione"
git remote add origin https://github.com/<tuo-utente>/yacin.git
git push -u origin main
```

Il ramo deve chiamarsi `main`: il workflow si attiva su quel ramo. Se usi un altro nome, cambia `branches: [main]` in `.github/workflows/collect.yml`.

Se carichi dal sito di GitHub, la cartella `.github/workflows` deve arrivare intera: alcuni sistemi nascondono le cartelle che iniziano con il punto.

## 3. Abilita GitHub Pages con Actions

1. Nel repository: **Settings → Pages**.
2. In **Build and deployment → Source** scegli **GitHub Actions**, non "Deploy from a branch".

## 4. Controlla i permessi di Actions

**Settings → Actions → General**:

- **Actions permissions**: "Allow all actions and reusable workflows", oppure almeno le azioni di GitHub (`actions/*`).
- **Workflow permissions**: va bene il predefinito. Il workflow chiede da sé i permessi che gli servono: scrittura sul ramo `data`, pubblicazione su Pages, riattivazione dello scheduler.

## 5. Facoltativo: alert con ntfy

ntfy recapita una notifica push al telefono quando il workflow trova un incidente nuovo, anche ad app chiusa.

1. Scegli un **nome di topic lungo e casuale**, ad esempio `yacin-7f3k9q2m4x8v`. Su ntfy.sh chiunque conosca il nome può leggere il topic: il nome fa da password.
2. Nell'app ntfy: **+** → **Subscribe to topic** → inserisci il nome → server `ntfy.sh`.
3. Su GitHub: **Settings → Secrets and variables → Actions → New repository secret**
   - Nome `NTFY_TOPIC`, valore il nome del topic.
4. Facoltativo, nella scheda **Variables**:
   - `NTFY_MIN_SEVERITY`: gravità minima per l'alert, da `1` (ogni incidente, predefinito) a `5` (solo critici). Con `1` aspettati decine di notifiche al giorno: i gruppi ransomware pubblicano molte rivendicazioni. `3` è un buon compromesso.
   - `NTFY_MAX`: massimo di notifiche singole per esecuzione (predefinito `15`; le eccedenti diventano una notifica riassuntiva).
   - `NTFY_SERVER`: se usi un server ntfy tuo. Con un topic protetto aggiungi il secret `NTFY_TOKEN`.

Toccando la notifica si apre la scheda dell'incidente nella PWA.

## 6. Facoltativo: arricchimento con Claude

Per ogni incidente nuovo, Claude verifica che sia davvero un incidente (scarta i falsi positivi), indica il paese della vittima e il tipo, assegna una gravità motivata e scrive una sintesi in italiano. La stima a regole resta visibile nella scheda.

1. Crea una chiave su platform.claude.com e imposta un limite di spesa sull'organizzazione.
2. Aggiungi il secret `ANTHROPIC_API_KEY`.
3. Facoltativo, nelle **Variables**:
   - `YACIN_AI_MODEL`: predefinito `claude-haiku-5-5`.
   - `YACIN_AI_MAX`: massimo di incidenti valutati per esecuzione (predefinito `60`).

**Costo indicativo.** Con il volume tipico (200–300 incidenti nuovi al giorno, lotti da 15), circa 2,5 milioni di token in ingresso e 1 milione in uscita al mese. Al listino di Haiku 5.5 (0,10 $ per milione in ingresso, 0,50 $ in uscita, per richieste sotto i 100.000 token) fa meno di 1 $ al mese. I lotti restano molto sotto la soglia dei 100.000 token.

## 7. Primo avvio

1. **Actions** → workflow **yacin collect & deploy** → **Run workflow**. Il push del passo 2 l'ha già avviato una volta.
2. Attendi 2–4 minuti. Nel log del passo "Raccogli, arricchisci, notifica" trovi una riga per fonte (`ok` o `ERR`) e un riepilogo finale.
3. Al primo avvio non partono alert: l'archivio iniziale non è "nuovo".
4. Apri `https://<tuo-utente>.github.io/yacin/`. Nella vista **Fonti** compare "Backend yacin — ok, dati di …" con lo stato delle fonti interrogate dal server.

Da qui il workflow gira da solo ai minuti 7, 22, 37 e 52 di ogni ora. GitHub può ritardare le esecuzioni pianificate di qualche minuto.

## 8. Installa la PWA sul telefono

1. Apri l'indirizzo in Chrome su Android → menu ⋮ → **Installa app** (o "Aggiungi a schermata Home").
2. Nell'app tocca **Alert** se vuoi anche le notifiche del browser. Con ntfy attivo non sono necessarie.

## 9. Come funziona

```
GitHub Actions (ogni 15 min)
  ├─ legge l'archivio dal ramo "data"
  ├─ interroga: ransomware.live · Have I Been Pwned · Cyberwatch · ransomNews · GDELT · feed RSS
  ├─ unisce e deduplica (30 giorni) ─ Claude sui nuovi (facoltativo)
  ├─ ntfy per i nuovi (facoltativo)
  ├─ salva l'archivio nel ramo "data" (sempre un solo commit: niente storia che cresce)
  ├─ aggiorna l'archivio storico nel ramo "history" (NDJSON mensile, un commit al giorno)
  └─ pubblica su Pages: PWA, storico/, data/recent.json (72 h), data/incidents.json (30 giorni),
     data/history/ (colonnare per i grafici, testi, CSV)

PWA
  ├─ legge data/recent.json (data/incidents.json al primo uso o dopo 60 h)
  └─ se il backend non risponde o è vecchio di oltre 90 min, interroga le fonti dirette
```

- Il ramo `data` contiene solo `incidents.json` e viene sovrascritto a ogni esecuzione. Non va modificato a mano.
- Cancellando il ramo `data` l'archivio riparte da zero, e la prima esecuzione successiva non invia alert.

## 9-bis. Archivio storico e app "storico"

Non richiedono configurazione: dalla prima esecuzione dopo l'aggiornamento il workflow
- crea il ramo **`history`** con un file NDJSON per mese (`history/AAAA-MM.ndjson`): è il database permanente. Viene salvato con **un commit al giorno**, che durante la giornata si aggiorna, quindi la storia resta leggibile e non esplode;
- alla prima esecuzione importa per intero **Cyberwatch** (dal 2022) e **Have I Been Pwned** (dal 2007), oltre a **ransomNews** (Italia, dal 2020), poi aggiunge tutto ciò che raccoglie;
- pubblica su Pages `data/history/`: tabelle colonnari per i grafici, testi per mese e CSV. Il formato è descritto in **[DATI.md](DATI.md)**.

L'app storico è su `https://<tuo-utente>.github.io/yacin/storico/`, raggiungibile anche dalla voce **Storico** nella barra in basso di yacin. È una PWA separata: dal telefono si installa come seconda app (menu ⋮ → Installa app).

Il ramo `history` non va modificato né cancellato: è l'unica copia completa. Per sicurezza puoi scaricarne una copia di tanto in tanto (`git clone -b history …`) o usare il CSV completo `data/history/yacin-history.csv`.

## 10. Variabili e secret (riepilogo)

| Nome | Tipo | Predefinito | A cosa serve |
|---|---|---|---|
| `NTFY_TOPIC` | secret | — | attiva gli alert ntfy |
| `NTFY_TOKEN` | secret | — | topic ntfy protetto |
| `NTFY_SERVER` | variable | `https://ntfy.sh` | server ntfy |
| `NTFY_MIN_SEVERITY` | variable | `1` | soglia degli alert |
| `NTFY_MAX` | variable | `15` | notifiche per esecuzione |
| `ANTHROPIC_API_KEY` | secret | — | attiva l'arricchimento Claude |
| `YACIN_AI_MODEL` | variable | `claude-haiku-5-5` | modello |
| `YACIN_AI_MAX` | variable | `60` | incidenti valutati per esecuzione |
| `YACIN_LOOKBACK_DAYS` | variable | `30` | giorni di archivio |
| `APP_URL` | variable | indirizzo Pages | link nelle notifiche (dominio personalizzato) |

## 11. Problemi frequenti

| Sintomo | Causa probabile | Rimedio |
|---|---|---|
| Il passo "Pubblica su GitHub Pages" fallisce con un errore di permessi o di ambiente | Pages non impostato su "GitHub Actions" | passo 3 |
| `Branch "…" is not allowed to deploy to github-pages` | ramo diverso da quello predefinito | usa `main`, oppure Settings → Environments → github-pages → regole di deploy |
| Una fonte è sempre `ERR … HTTP 403/429` | la fonte limita o blocca gli indirizzi dei server GitHub | se è sporadico, ignora: il dato arriva al giro dopo. Se è costante, disattiva quel feed in `core.js` (`DEFAULTS.feeds`, campo `on`) |
| Il workflow non parte più da solo | disattivato da GitHub per inattività o per uso eccessivo | Actions → workflow → **Enable workflow**. Il passo finale "Mantieni attivo" serve a prevenirlo |
| La PWA mostra dati vecchi | cache del service worker o di Pages (~10 min) | chiudi e riapri l'app; controlla l'ora del backend nella vista Fonti |
| Nessuna notifica ntfy | primo avvio, soglia alta, topic sbagliato | controlla la riga finale del log: "ntfy: N notifiche" |

## 12. Note su condizioni d'uso e licenze

- **GitHub Actions.** Le condizioni chiedono di usare i runner per attività legate al progetto del repository. Qui il workflow produce e pubblica i dati del sito del progetto stesso, ma un uso molto intenso può essere letto diversamente. Per questo l'intervallo è di 15 minuti e non 5. Se GitHub segnalasse un problema, porta il cron a 30 minuti o sposta la raccolta su un altro servizio.
- **Dati Cyberwatch** (Casualtek): licenza CC BY-NC 4.0, quindi solo uso non commerciale e con attribuzione (già presente nell'app). Se un giorno yacin diventasse parte di un servizio a pagamento, questa fonte va rimossa: togli il task "Cyberwatch" in `scripts/collect.cjs`.
- **ransomNews**: dati liberi, con obbligo di citare la fonte (già presente nell'app).
- **ransomware.live** e **ransomNews**: le rivendicazioni dei gruppi criminali non sono verificate.
- **Codice yacin**: GNU GPL v3 o successiva.

## 13. Aggiornare l'app

Modifica i file e fai push su `main`: il workflow ripubblica subito. Il service worker scarica la nuova versione alla successiva apertura dell'app. Se cambi i file della PWA, aumenta anche `CACHE` in `sw.js` (`yacin-vN`).
