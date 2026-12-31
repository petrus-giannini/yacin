#!/usr/bin/env node
/*
 * yacin — collector per GitHub Actions.
 * Interroga le fonti, unisce con l'archivio precedente, (opzionale) arricchisce i nuovi
 * incidenti con Claude, invia gli alert via ntfy e scrive data/incidents.json e data/recent.json.
 *
 * Uso: node scripts/collect.cjs --state <archivio-precedente.json> --out <cartella>
 *        [--history <cartella NDJSON del ramo history> --history-out <cartella pubblicata>]
 *
 * Variabili d'ambiente (tutte facoltative):
 *   ANTHROPIC_API_KEY   abilita l'arricchimento con Claude
 *   YACIN_AI_MODEL      modello (predefinito claude-haiku-5-5)
 *   YACIN_AI_MAX        massimo incidenti arricchiti per esecuzione (predefinito 60)
 *   NTFY_TOPIC          abilita gli alert su ntfy
 *   NTFY_SERVER         server ntfy (predefinito https://ntfy.sh)
 *   NTFY_TOKEN          token di accesso, se il topic è protetto
 *   NTFY_MIN_SEVERITY   gravità minima per l'alert, 1–5 (predefinito 1 = ogni incidente)
 *   NTFY_MAX            massimo notifiche singole per esecuzione (predefinito 15)
 *   APP_URL             indirizzo pubblico della PWA (predefinito: GitHub Pages del repository)
 *   YACIN_LOOKBACK_DAYS giorni di archivio (predefinito 30)
 *
 * Copyright (C) 2026 Pietro
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
'use strict';
const fs = require('fs');
const path = require('path');

globalThis.self = globalThis;
require(path.join(__dirname, '..', 'core.js'));
const Y = globalThis.YACIN;
const I = Y.internals;
Y.loadCountries(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'countries.json'), 'utf8')));

const env = process.env;
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const OUT = args.out || 'data';
const STATE = args.state || '';
const HISTORY = args.history || '';
const HISTORY_OUT = args['history-out'] || '';
const H = require('./history.cjs');
const UA = 'yacin-collector/1.0 (+https://github.com/' + (env.GITHUB_REPOSITORY || 'yacin') + ')';

// tutte le richieste del core passano di qui: User-Agent esplicito
const realFetch = globalThis.fetch;
globalThis.YACIN_FETCH = (url, opts) => realFetch(url, Object.assign({}, opts, {
  headers: Object.assign({ 'User-Agent': UA, Accept: 'application/json, text/xml, application/xml, */*' }, (opts && opts.headers) || {})
}));

const cfg = Object.assign({}, Y.DEFAULTS, {
  proxy: '',               // dal runner niente proxy: le fonti sono raggiungibili direttamente
  lookbackDays: +env.YACIN_LOOKBACK_DAYS || 30
});
// le fonti con uno storico completo (HIBP, Cyberwatch, ransomNews) vengono lette per intero: l'archivio storico
// le conserva tutte, quello dei 30 giorni le filtra in merge()
const cfgAll = Object.assign({}, cfg, { lookbackDays: 36500 });

/* ------------------------------ RSS/Atom ------------------------------ */
const decodeCdata = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
function tag(block, names) {
  for (const n of names) {
    const m = block.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>', 'i'));
    if (m) return decodeCdata(m[1]).trim();
  }
  return '';
}
function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map(b => {
    let link = tag(b, ['link']);
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); if (m) link = m[1]; }
    const cats = [...b.matchAll(/<category(?:\s[^>]*?term="([^"]*)")?[^>]*?(?:\/>|>([\s\S]*?)<\/category>)/gi)].map(m => decodeCdata(m[1] || m[2] || '').trim());
    return {
      title: tag(b, ['title']),
      link: link.replace(/&amp;/g, '&'),
      guid: tag(b, ['guid', 'id']),
      pubDate: tag(b, ['pubDate', 'published', 'updated', 'dc:date']),
      description: tag(b, ['description', 'summary', 'content:encoded', 'content']),
      categories: cats
    };
  });
}
async function fetchText(url, ms) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 30000);
  try {
    const r = await globalThis.YACIN_FETCH(url, { signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'timeout' : (e.message || String(e)) + (e.cause && e.cause.code ? ' (' + e.cause.code + ')' : '')); } finally { clearTimeout(t); }
}
async function fetchFeedXml(feed) {
  const xml = await fetchText(feed.url, 30000);
  const items = parseFeed(xml);
  if (!items.length) throw new Error('nessun elemento nel feed; inizio risposta: ' + JSON.stringify(xml.slice(0, 80)));
  // RFC 822 (pubDate) -> Date.parse lo gestisce; normalizziamo in ISO
  for (const it of items) { const t = Date.parse(it.pubDate); if (!isNaN(t)) it.pubDate = new Date(t).toISOString(); }
  return I.feedItemsToIncidents(feed, items);
}

/* ------------------------------ Claude ------------------------------ */
const TYPES = Object.keys(Y.TYPES);
async function enrich(items) {
  const key = env.ANTHROPIC_API_KEY;
  if (!key || !items.length) return { used: false, n: 0 };
  const model = env.YACIN_AI_MODEL || 'claude-haiku-5-5';
  const max = +env.YACIN_AI_MAX || 60;
  const todo = items.slice(0, max);
  let n = 0, errors = 0;
  const system = 'Sei un analista di cyber threat intelligence. Ricevi un array JSON di notizie su possibili incidenti informatici. ' +
    'Per ciascuna restituisci un oggetto con: id (invariato); is_incident (true se descrive un incidente reale subito da una vittima: attacco, violazione, rivendicazione, interruzione; false per guide, prodotti, avvisi generici, ricerche senza vittima); ' +
    'country (codice ISO 3166-1 alpha-2 del paese della VITTIMA, null se ignoto o globale); type (uno tra: ' + TYPES.join(', ') + '); ' +
    'severity (intero 1–5: 1 informativo, 2 basso impatto o vittima piccola, 3 medio: organizzazione rilevante o dati personali, 4 alto: servizi essenziali, sanità, PA, infrastrutture, milioni di persone, attore statale, 5 critico: impatto nazionale o vite a rischio, infrastrutture critiche ferme); ' +
    'reason (motivazione in italiano, max 160 caratteri); summary_it (sintesi in italiano, max 280 caratteri, solo fatti presenti nel testo). ' +
    'Rispondi SOLO con un array JSON valido, nessun altro testo.';
  for (let i = 0; i < todo.length; i += 15) {
    const batch = todo.slice(i, i + 15);
    const payload = batch.map(x => ({ id: x.id, title: x.title, text: Y.clip(x.summary || '', 700), sector: x.sector || '', actor: x.actor || '', source: x.source, country_hint: x.country || null }));
    try {
      const r = await realFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 4096, system, messages: [{ role: 'user', content: JSON.stringify(payload) }] })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
      const d = await r.json();
      const text = (d.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      const arr = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim());
      const byId = new Map(batch.map(x => [x.id, x]));
      for (const a of Array.isArray(arr) ? arr : []) {
        const inc = byId.get(a && a.id); if (!inc) continue;
        const sev = Math.round(+a.severity);
        inc.ai = {
          model,
          incident: a.is_incident !== false,
          severity: sev >= 1 && sev <= 5 ? sev : null,
          reason: typeof a.reason === 'string' ? a.reason.slice(0, 200) : '',
          summary_it: typeof a.summary_it === 'string' ? a.summary_it.slice(0, 320) : ''
        };
        if (TYPES.includes(a.type)) { inc.type = a.type; inc.ai.type = a.type; }
        const c = typeof a.country === 'string' ? a.country.toUpperCase() : null;
        if (c && Y.countries()[c] && inc.countryHow !== 'fonte') { inc.country = c; inc.countryHow = 'analisi AI'; inc.ai.country = c; }
        Y.finalize(inc);
        n++;
      }
    } catch (e) {
      errors++;
      console.warn('[ai] lotto non arricchito:', e.message);
    }
  }
  return { used: true, n, errors, model };
}

/* ------------------------------ ntfy ------------------------------ */
function appUrl() {
  if (env.APP_URL) return env.APP_URL.replace(/\/?$/, '/');
  const [owner, repo] = (env.GITHUB_REPOSITORY || '/').split('/');
  if (!owner) return '';
  return repo.toLowerCase() === owner.toLowerCase() + '.github.io' ? 'https://' + repo + '/' : 'https://' + owner + '.github.io/' + repo + '/';
}
async function ntfy(items) {
  const topic = env.NTFY_TOPIC;
  if (!topic || !items.length) return 0;
  const server = (env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const min = +env.NTFY_MIN_SEVERITY || 1;
  const max = +env.NTFY_MAX || 15;
  const sel = items.filter(i => i.severity >= min).sort((a, b) => b.severity - a.severity);
  const base = appUrl();
  const headers = { 'content-type': 'application/json' };
  if (env.NTFY_TOKEN) headers.Authorization = 'Bearer ' + env.NTFY_TOKEN;
  const prio = { 5: 5, 4: 4, 3: 3, 2: 2, 1: 2 };
  const tags = { 5: ['rotating_light'], 4: ['warning'], 3: ['large_orange_diamond'], 2: ['small_blue_diamond'], 1: ['white_small_square'] };
  let sent = 0;
  const post = async body => {
    const r = await realFetch(server, { method: 'POST', headers, body: JSON.stringify(Object.assign({ topic }, body)) });
    if (!r.ok) throw new Error('ntfy HTTP ' + r.status);
    sent++;
  };
  for (const inc of sel.slice(0, max)) {
    const t = Y.alertText(inc);
    try {
      await post({
        title: t.title, message: (inc.ai && inc.ai.summary_it) || t.body, priority: prio[inc.severity], tags: tags[inc.severity],
        click: base ? base + 'index.html?inc=' + encodeURIComponent(inc.id) + '#lista' : (inc.url || undefined)
      });
    } catch (e) { console.warn('[ntfy]', e.message); }
  }
  if (sel.length > max) {
    try { await post({ title: 'yacin: altri ' + (sel.length - max) + ' nuovi incidenti', message: 'Apri l’app per vederli tutti.', priority: 2, click: base || undefined }); }
    catch (e) { console.warn('[ntfy]', e.message); }
  }
  return sent;
}

/* ------------------------------ main ------------------------------ */
async function main() {
  let prev = [];
  if (STATE && fs.existsSync(STATE)) {
    try { const d = JSON.parse(fs.readFileSync(STATE, 'utf8')); prev = Array.isArray(d) ? d : d.incidents || []; }
    catch (e) { console.warn('archivio precedente illeggibile, si riparte da zero:', e.message); }
  }
  const firstRun = prev.length === 0;

  const tasks = [
    ['ransomware.live', () => I.fetchRansomware(cfg)],
    ['Have I Been Pwned', () => I.fetchHibp(cfgAll)],
    ['Cyberwatch', () => I.fetchCyberwatch(cfgAll)],
    ['ransomNews', () => I.fetchRansomnews(cfgAll)],
    ['GDELT', () => I.fetchGdelt({ json: true })],
    ...cfg.feeds.filter(f => f.on).map(f => [f.name, () => fetchFeedXml(f)])
  ];
  const status = {};
  const results = await Promise.all(tasks.map(async ([name, fn]) => {
    const t0 = Date.now();
    try { const r = await fn(); status[name] = { ok: true, n: r.length, ms: Date.now() - t0, at: Date.now() }; return r; }
    catch (e) { status[name] = { ok: false, err: String(e.message || e), at: Date.now() }; return []; }
  }));
  for (const [n, s] of Object.entries(status)) console.log((s.ok ? 'ok  ' : 'ERR ') + n + (s.ok ? ' — ' + s.n + ' elementi' : ' — ' + s.err));
  const okCount = Object.values(status).filter(s => s.ok).length;
  if (!okCount) { console.error('Nessuna fonte raggiungibile: archivio non aggiornato.'); process.exit(1); }

  const { list, added } = I.merge(prev, results.flat(), cfg);

  // arricchimento solo dei nuovi (e di quelli recenti rimasti senza valutazione, entro il limite)
  const recentNoAi = list.filter(i => !i.ai && !added.includes(i) && Date.now() - i.date < 2 * 864e5);
  const ai = await enrich(added.concat(recentNoAi));
  let incidents = list.filter(i => !(i.ai && i.ai.incident === false));
  const dropped = list.length - incidents.length;
  const newOnes = added.filter(i => !(i.ai && i.ai.incident === false));

  const sent = firstRun ? 0 : await ntfy(newOnes.filter(I.isFresh));

  // archivio storico permanente: tutto ciò che è stato raccolto, con le valutazioni più recenti
  let hist = null;
  if (HISTORY) {
    const all = new Map();
    for (const i of results.flat()) all.set(i.id, i);
    for (const i of list) all.set(i.id, i); // versione arricchita (AI, fonti unite)
    hist = H.update(HISTORY, [...all.values()], Y);
    if (HISTORY_OUT) H.writeDerived(hist.byId, HISTORY_OUT, Y, { status });
    console.log(`storico: ${hist.total} record · nuovi ${hist.inserted} · aggiornati ${hist.changed} · mesi riscritti ${hist.months}`);
  }

  for (const i of incidents) { delete i._b; delete i.firstSeen; }
  const now = Date.now();
  const meta = {
    version: 1, generated: now, lookbackDays: cfg.lookbackDays, status,
    ai: ai.used ? ai.model + ' (' + ai.n + ' valutati' + (ai.errors ? ', ' + ai.errors + ' lotti in errore' : '') + ')' : null,
    attribution: 'Dati: ransomware.live, Have I Been Pwned, GDELT, testate RSS, Cyberwatch di Casualtek (CC BY-NC 4.0), ransomNews (ransomnews.online).'
  };
  // ultime 72 ore per data o per prima raccolta: alcune fonti pubblicano con qualche giorno di ritardo
  const isRecent = i => {
    const h = hist && hist.byId.get(i.id);
    return now - i.date < 72 * 3600e3 || (!!h && now - h.seen < 72 * 3600e3);
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'incidents.json'), JSON.stringify(Object.assign({}, meta, { incidents })));
  fs.writeFileSync(path.join(OUT, 'recent.json'), JSON.stringify(Object.assign({}, meta, { incidents: incidents.filter(isRecent) })));
  console.log(`archivio: ${incidents.length} incidenti · nuovi: ${newOnes.length} · scartati dall'AI: ${dropped} · ` +
    `AI: ${meta.ai || 'disattivata'} · ntfy: ${env.NTFY_TOPIC ? sent + ' notifiche' : 'disattivato'}${firstRun ? ' (primo avvio: nessun alert)' : ''}`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { parseFeed, main };
