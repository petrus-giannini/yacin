/*
 * yacin — archivio storico permanente.
 *
 * Formato canonico (ramo git "history"): un file NDJSON per mese, history/AAAA-MM.ndjson,
 * un incidente per riga, ordinato per id. È il database: si aggiorna per upsert, non si cancella mai.
 *
 * Formati derivati per GitHub Pages (rigenerati a ogni esecuzione in <pages>/data/history/):
 *   index.json            manifest: anni, mesi, conteggi, dimensioni, aggiornamento
 *   facts-AAAA.json       tabella colonnare delle dimensioni di un anno (grafici e filtri)
 *   AAAA-MM.docs.json     testi del mese allineati per riga (titolo, vittima, sintesi, URL), su richiesta
 *   AAAA-MM.csv           tabella piatta del mese (Excel, pandas, R)
 *   yacin-history.csv     tutto l'archivio in un solo CSV
 *
 * Copyright (C) 2026 Pietro
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SCHEMA = 1;
const DAY = 864e5;
const monthOf = ms => new Date(ms).toISOString().slice(0, 7);

const EXTRA = ['province', 'region', 'site', 'dataGb', 'confirmed'];

// riduce un incidente al record canonico da conservare
function toRecord(inc, Y, now, prev) {
  const r = {
    id: inc.id,
    source: inc.source,
    date: inc.date,
    attackDate: inc.attackDate || null,
    title: inc.title || '',
    summary: Y.clip(inc.summary || '', 700),
    url: inc.url || '',
    country: inc.country || null,
    countryHow: inc.countryHow || null,
    sector: inc.sector || '',
    actor: inc.actor || '',
    victim: inc.victim || '',
    type: inc.type,
    severity: inc.severity,
    sevRule: 0, // calcolata in fondo, sui dati uniti
    pwnCount: inc.pwnCount || 0,
    unverified: !!inc.unverified,
    sources: (inc.sources || []).slice(0, 12).map(s => ({ name: s.name, url: s.url })),
    ai: inc.ai ? {
      model: inc.ai.model || '', severity: inc.ai.severity || null, type: inc.ai.type || null,
      country: inc.ai.country || null, reason: inc.ai.reason || '', summary_it: inc.ai.summary_it || ''
    } : null,
    seen: prev ? prev.seen : now,
    updated: now
  };
  // campi presenti solo dove la fonte li dà: così i record delle altre fonti restano identici
  for (const k of EXTRA) { const v = inc[k] || (prev && prev[k]); if (v) r[k] = v; }
  if (prev) {
    // le fonti si accumulano; un dato noto non viene perso da un aggiornamento più povero
    const m = new Map();
    for (const s of [...(prev.sources || []), ...r.sources]) if (s && s.url && !m.has(s.url)) m.set(s.url, s);
    r.sources = [...m.values()].slice(0, 12);
    if (!r.country && prev.country) { r.country = prev.country; r.countryHow = prev.countryHow; }
    if (!r.ai && prev.ai) { r.ai = prev.ai; r.severity = prev.severity; r.type = prev.type || r.type; }
    for (const k of ['summary', 'sector', 'actor']) if (!r[k] && prev[k]) r[k] = prev[k];
    if (!r.attackDate && prev.attackDate) r.attackDate = prev.attackDate;
    r.date = prev.date || r.date; // la partizione mensile resta stabile
  }
  if (r.confirmed) r.unverified = false;
  r.sevRule = Y.classify(Object.assign({}, inc, { sector: r.sector, sources: r.sources, unverified: r.unverified, ai: null })).severity;
  if (!r.ai) r.severity = r.sevRule;
  return r;
}

const sameContent = (a, b) => {
  const x = Object.assign({}, a, { updated: 0 }), y = Object.assign({}, b, { updated: 0 });
  return JSON.stringify(x) === JSON.stringify(y);
};

function loadArchive(dir) {
  const byId = new Map();
  const months = {};
  if (!fs.existsSync(dir)) return { byId, months };
  for (const f of fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}\.ndjson$/.test(f)).sort()) {
    const m = f.slice(0, 7);
    const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean);
    months[m] = lines.length;
    for (const [n, line] of lines.entries()) {
      let r;
      // un file illeggibile blocca tutto: meglio fermarsi che riscrivere l'archivio con dati persi
      try { r = JSON.parse(line); } catch (e) { throw new Error(`archivio storico corrotto: ${f} riga ${n + 1}`); }
      byId.set(r.id, r);
    }
  }
  return { byId, months };
}

/* ------------------------------ derivati ------------------------------ */
const csvCell = v => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const CSV_COLS = ['id', 'date_utc', 'attack_date', 'source', 'type', 'severity', 'severity_rules', 'country', 'country_name',
  'sector', 'actor', 'victim', 'title', 'url', 'n_sources', 'pwn_count', 'unverified', 'ai_model', 'summary', 'province', 'region', 'data_gb', 'confirmed'];
function csvRow(r, Y) {
  const C = Y.countries() || {};
  const iso = t => t ? new Date(t).toISOString().replace('.000Z', 'Z') : '';
  return [r.id, iso(r.date), iso(r.attackDate), r.source, r.type, r.severity, r.sevRule, r.country || '',
    r.country && C[r.country] ? C[r.country].it : '', r.sector, r.actor, r.victim, r.title, r.url,
    (r.sources || []).length, r.pwnCount || '', r.unverified ? 1 : 0, r.ai ? r.ai.model : '',
    (r.ai && r.ai.summary_it) || r.summary, r.province, r.region, r.dataGb || '', r.confirmed ? 1 : ''].map(csvCell).join(',');
}

// tabella colonnare con dizionari: ogni dimensione testuale diventa un indice intero
function columnar(rows) {
  const dicts = { source: [], type: [], country: [], actor: [], sector: [], outlet: [], region: [], province: [] };
  const idx = {};
  for (const k in dicts) idx[k] = new Map();
  const code = (k, v) => {
    v = v == null ? '' : String(v);
    let i = idx[k].get(v);
    if (i === undefined) { i = dicts[k].length; dicts[k].push(v); idx[k].set(v, i); }
    return i;
  };
  const cols = { day: [], sev: [], sevRule: [], type: [], source: [], country: [], actor: [], sector: [], outlet: [], region: [], province: [], nsrc: [], pwn: [], ai: [], unv: [] };
  for (const r of rows) {
    cols.day.push(Math.floor(r.date / DAY));              // giorno UTC dall'epoca
    cols.sev.push(r.severity);
    cols.sevRule.push(r.sevRule);
    cols.type.push(code('type', r.type));
    cols.source.push(code('source', r.source));
    cols.country.push(code('country', r.country || ''));
    cols.actor.push(code('actor', r.actor || ''));
    cols.sector.push(code('sector', normSector(r.sector)));
    cols.outlet.push(code('outlet', (r.sources && r.sources[0] && r.sources[0].name) || ''));
    cols.region.push(code('region', r.region));
    cols.province.push(code('province', r.province));
    cols.nsrc.push((r.sources || []).length);
    cols.pwn.push(r.pwnCount || 0);
    cols.ai.push(r.ai ? 1 : 0);
    cols.unv.push(r.unverified ? 1 : 0);
  }
  return { dicts, cols };
}
// i settori arrivano in forme diverse: domini (HIBP), etichette ransomware.live, vuoti
function normSector(s) {
  s = String(s || '').trim();
  if (!s || /^not found$/i.test(s)) return '';
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s)) return ''; // un dominio non è un settore
  return s.length > 60 ? s.slice(0, 60) : s;
}

function writeDerived(byId, outDir, Y, meta) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (/\.(json|csv)$/.test(f)) fs.unlinkSync(path.join(outDir, f));
  const byMonth = new Map();
  for (const r of byId.values()) {
    const m = monthOf(r.date);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(r);
  }
  const months = [], years = [];
  const all = [CSV_COLS.join(',')];
  const byYear = new Map();
  for (const m of [...byMonth.keys()].sort()) {
    const rows = byMonth.get(m).sort((a, b) => a.date - b.date || (a.id < b.id ? -1 : 1));
    // testi: uno per mese, caricati solo quando servono (tabella, ricerca, dettaglio)
    const docs = {
      v: SCHEMA, month: m, n: rows.length,
      id: rows.map(r => r.id), title: rows.map(r => r.title), victim: rows.map(r => r.victim),
      url: rows.map(r => r.url), summary: rows.map(r => (r.ai && r.ai.summary_it) || Y.clip(r.summary || '', 300)),
      reason: rows.map(r => (r.ai && r.ai.reason) || '')
    };
    const dj = JSON.stringify(docs);
    fs.writeFileSync(path.join(outDir, m + '.docs.json'), dj);
    const csv = rows.map(r => csvRow(r, Y));
    fs.writeFileSync(path.join(outDir, m + '.csv'), '\ufeff' + [CSV_COLS.join(',')].concat(csv).join('\r\n') + '\r\n');
    all.push(...csv);
    months.push({ m, n: rows.length, docs: dj.length });
    const y = m.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, []);
    rows.forEach((r, i) => byYear.get(y).push([r, m, i]));
  }
  // dimensioni: una tabella colonnare per anno (poche richieste, pochi KB)
  for (const [y, list] of [...byYear.entries()].sort()) {
    const c = columnar(list.map(x => x[0]));
    const mdict = [...new Set(list.map(x => x[1]))];
    c.dicts.month = mdict;
    c.cols.month = list.map(x => mdict.indexOf(x[1]));
    c.cols.row = list.map(x => x[2]);              // riga nel file docs del mese
    const fj = JSON.stringify(Object.assign({ v: SCHEMA, year: y, n: list.length }, c));
    fs.writeFileSync(path.join(outDir, 'facts-' + y + '.json'), fj);
    years.push({ y, n: list.length, bytes: fj.length });
  }
  fs.writeFileSync(path.join(outDir, 'yacin-history.csv'), '\ufeff' + all.join('\r\n') + '\r\n');
  const index = Object.assign({
    v: SCHEMA,
    generated: Date.now(),
    total: byId.size,
    first: months.length ? months[0].m : null,
    last: months.length ? months[months.length - 1].m : null,
    years,
    months,
    severity: [1, 2, 3, 4, 5].map(s => Y.SEVERITY[s].label),
    types: Y.TYPES,
    license: 'Codice GPL-3.0-or-later. Dati Cyberwatch (Casualtek) CC BY-NC 4.0; rivendicazioni italiane di ransomNews (ransomnews.online), da citare come fonte; altre fonti secondo le rispettive condizioni.'
  }, meta || {});
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index));
  return index;
}

/* ------------------------------ upsert ------------------------------ */
// incidents: incidenti normalizzati (stesso modello della PWA)
function update(dir, incidents, Y) {
  const now = Date.now();
  const { byId, months: before } = loadArchive(dir);
  const countBefore = byId.size;
  const touched = new Set();
  let inserted = 0, changed = 0;
  const I = Y.internals;
  const claims = [...byId.values()].filter(I.claimKind);
  for (let inc of incidents) {
    if (!inc || !inc.id || !inc.date || isNaN(inc.date)) continue;
    if (inc.ai && inc.ai.incident === false) continue; // scartato dalla verifica AI
    let prev = byId.get(inc.id);
    if (!prev && I.claimKind(inc)) { // stesso attacco già in archivio da un'altra fonte: si completa quel record
      const same = claims.find(c => I.sameClaim(c, inc));
      if (same) { prev = byId.get(same.id); inc = I.enrichClaim(Object.assign({}, prev), inc); }
    }
    const r = toRecord(inc, Y, now, prev);
    if (prev && sameContent(prev, r)) continue;
    byId.set(r.id, r);
    if (!prev && I.claimKind(r)) claims.push(r);
    touched.add(monthOf(r.date));
    if (prev) changed++; else inserted++;
  }
  if (byId.size < countBefore) throw new Error('archivio storico: il numero di record diminuirebbe, scrittura annullata');
  fs.mkdirSync(dir, { recursive: true });
  for (const m of touched) {
    const rows = [...byId.values()].filter(r => monthOf(r.date) === m).sort((a, b) => (a.id < b.id ? -1 : 1));
    if (before[m] && rows.length < before[m]) throw new Error(`archivio storico: ${m} perderebbe record, scrittura annullata`);
    fs.writeFileSync(path.join(dir, m + '.ndjson'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  }
  return { byId, inserted, changed, months: touched.size, total: byId.size };
}

module.exports = { update, loadArchive, writeDerived, columnar, normSector, SCHEMA };
