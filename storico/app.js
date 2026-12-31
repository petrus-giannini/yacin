/*
 * yacin storico — grafici e approfondimenti sull'archivio storico.
 * Legge i file colonnari prodotti da scripts/history.cjs (data/history/), filtra in memoria
 * e disegna con Observable Plot. Tutti i filtri valgono per tutta la pagina.
 *
 * Copyright (C) 2026 Pietro
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
{
  'use strict';
  const BASE = '../data/history/';
  const LIBS = [
    'https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js',
    'https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.19/dist/plot.umd.min.js',
    'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js'
  ];
  const WORLD = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json';
  const DAY = 864e5;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '#';
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const nf = new Intl.NumberFormat('it-IT');
  const fmtN = n => nf.format(n);
  const fmtBig = n => n >= 1e9 ? (n / 1e9).toLocaleString('it-IT', { maximumFractionDigits: 1 }) + ' mld' : n >= 1e6 ? (n / 1e6).toLocaleString('it-IT', { maximumFractionDigits: 1 }) + ' mln' : fmtN(n);
  const inc = n => fmtN(n) + (n === 1 ? ' incidente' : ' incidenti');
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
  const dDate = d => new Date(d * DAY);
  const fmtDay = d => dDate(d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const isoDay = d => dDate(d).toISOString().slice(0, 10);

  const SEV = ['', 'Informativo', 'Basso', 'Medio', 'Alto', 'Critico'];
  // ordine fisso degli slot categoriali (validato sulle coppie adiacenti): il colore segue il tipo, mai il rango
  const TYPE_ORDER = ['ransomware', 'breach', 'ddos', 'espionage', 'malware', 'exploit', 'supply', 'destructive', 'other'];
  const TYPE_SLOT = { ransomware: '--s1', breach: '--s2', ddos: '--s3', espionage: '--s4', malware: '--s5', exploit: '--s6', supply: '--s7', destructive: '--s8', other: '--other' };
  let TYPE_LABEL = {};
  const SRC_LABEL = { ransomware: 'ransomware.live', hibp: 'Have I Been Pwned', gdelt: 'GDELT', rss: 'Testate specializzate', cyberwatch: 'Cyberwatch', ransomnews: 'ransomNews (Italia)' };
  const HASH_KEYS = [['type', 'tipo'], ['src', 'fonte'], ['country', 'paese'], ['region', 'regione'], ['province', 'provincia'], ['actor', 'attore'], ['sector', 'settore'], ['q', 'q']];

  /* ---------------- stato ---------------- */
  const D = { n: 0 };                 // colonne dei fatti (tutto l'archivio)
  const DICT = { type: [], source: [], country: [], actor: [], sector: [], outlet: [], region: [], province: [], month: [] };
  const DOCS = new Map();             // mese -> Promise<docs>
  const C = {};                       // ISO2 -> {it, ccn3}
  const F = { period: '365', from: null, to: null, sev: new Set([1, 2, 3, 4, 5]), type: '', src: '', country: '', region: '', province: '', actor: '', sector: '', q: '' };
  const V = { gran: 'auto', color: 'sev', shown: 25 };
  let INDEX = null, libsReady = false, world = null, qRows = null, cur = null;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 5000);
  }
  async function getJSON(url, ms) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 15000);
    try {
      const r = await fetch(url, { signal: c.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      const t = setTimeout(() => rej(new Error('timeout')), 15000);
      s.src = src; s.crossOrigin = '';
      s.onload = () => { clearTimeout(t); res(); };
      s.onerror = () => { clearTimeout(t); rej(new Error('download fallito')); };
      document.head.appendChild(s);
    });
  }

  /* ---------------- caricamento dei fatti ---------------- */
  function ingest(files) {
    const n = files.reduce((a, f) => a + f.n, 0);
    const mk = T => new T(n);
    Object.assign(D, {
      n, day: mk(Int32Array), sev: mk(Int8Array), sevRule: mk(Int8Array), type: mk(Int16Array), source: mk(Int16Array),
      country: mk(Int16Array), actor: mk(Int32Array), sector: mk(Int32Array), outlet: mk(Int32Array), region: mk(Int16Array), province: mk(Int16Array), nsrc: mk(Int16Array),
      pwn: mk(Float64Array), ai: mk(Int8Array), unv: mk(Int8Array), month: mk(Int32Array), row: mk(Int32Array)
    });
    const gidx = {};
    for (const k in DICT) gidx[k] = new Map(DICT[k].map((v, i) => [v, i]));
    const remap = (k, local) => local.map(v => {
      let i = gidx[k].get(v);
      if (i === undefined) { i = DICT[k].length; DICT[k].push(v); gidx[k].set(v, i); }
      return i;
    });
    let o = 0;
    for (const f of files) {
      const m = {};
      for (const k in DICT) m[k] = remap(k, f.dicts[k] || ['']); // dati pubblicati prima di una colonna nuova: valore vuoto
      const c = f.cols;
      for (let i = 0; i < f.n; i++, o++) {
        D.day[o] = c.day[i]; D.sev[o] = c.sev[i]; D.sevRule[o] = c.sevRule[i];
        D.type[o] = m.type[c.type[i]]; D.source[o] = m.source[c.source[i]]; D.country[o] = m.country[c.country[i]];
        D.actor[o] = m.actor[c.actor[i]]; D.sector[o] = m.sector[c.sector[i]]; D.outlet[o] = m.outlet[c.outlet[i]];
        for (const k of ['region', 'province']) D[k][o] = m[k][c[k] ? c[k][i] : 0];
        D.nsrc[o] = c.nsrc[i]; D.pwn[o] = c.pwn[i]; D.ai[o] = c.ai[i]; D.unv[o] = c.unv[i];
        D.month[o] = m.month[c.month[i]]; D.row[o] = c.row[i];
      }
    }
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) { if (D.day[i] < lo) lo = D.day[i]; if (D.day[i] > hi) hi = D.day[i]; }
    D.minDay = lo; D.maxDay = hi;
    // da quando ogni fonte è presente in archivio: i confronti nel tempo devono tenerne conto
    D.srcFirst = DICT.source.map(() => Infinity);
    for (let i = 0; i < n; i++) if (D.day[i] < D.srcFirst[D.source[i]]) D.srcFirst[D.source[i]] = D.day[i];
  }
  const label = {
    type: i => TYPE_LABEL[DICT.type[i]] || DICT.type[i],
    source: i => SRC_LABEL[DICT.source[i]] || DICT.source[i],
    country: i => DICT.country[i] ? (C[DICT.country[i]] ? C[DICT.country[i]].it : DICT.country[i]) : 'Non indicato',
    region: i => DICT.region[i] || 'Non indicata',
    province: i => DICT.province[i] || 'Non indicata',
    actor: i => DICT.actor[i] || 'Non indicato',
    sector: i => DICT.sector[i] || 'Non indicato'
  };
  function docs(mi) {
    const m = DICT.month[mi];
    if (!DOCS.has(m)) DOCS.set(m, getJSON(BASE + m + '.docs.json', 20000).catch(e => { DOCS.delete(m); throw e; }));
    return DOCS.get(m);
  }

  /* ---------------- filtri ---------------- */
  const today = () => Math.floor(Date.now() / DAY);
  function range() {
    const end = Math.max(today(), D.maxDay || 0);
    let a, b = end;
    if (F.period === 'all') { a = D.minDay; b = D.maxDay; }
    else if (F.period === 'ytd') a = Math.floor(Date.UTC(new Date().getUTCFullYear(), 0, 1) / DAY);
    else if (F.period === 'custom') { a = F.from != null ? F.from : end - 364; b = F.to != null ? F.to : end; }
    else a = end - (+F.period) + 1;
    if (a > b) [a, b] = [b, a];
    return [a, b];
  }
  const idOf = (k, v) => v === '' ? -1 : DICT[k].indexOf(v);
  function filtered(r) {
    const [a, b] = r;
    const t = idOf('type', F.type), s = idOf('source', F.src), c = idOf('country', F.country), ac = idOf('actor', F.actor), se = idOf('sector', F.sector), rg = idOf('region', F.region), pr = idOf('province', F.province);
    const sev = F.sev, out = [];
    for (let i = 0; i < D.n; i++) {
      const d = D.day[i];
      if (d < a || d > b || !sev.has(D.sev[i])) continue;
      if (F.type && D.type[i] !== t) continue;
      if (F.src && D.source[i] !== s) continue;
      if (F.country && D.country[i] !== c) continue;
      if (F.region && D.region[i] !== rg) continue;
      if (F.province && D.province[i] !== pr) continue;
      if (F.actor && D.actor[i] !== ac) continue;
      if (F.sector && D.sector[i] !== se) continue;
      if (F.q && !(qRows && qRows.has(i))) continue;
      out.push(i);
    }
    return out;
  }
  // la ricerca testuale richiede i testi dei mesi nel periodo: si caricano solo quando serve
  async function prepareSearch(r) {
    qRows = null;
    if (!F.q) return;
    const q = F.q.toLowerCase();
    const months = new Set();
    for (let i = 0; i < D.n; i++) if (D.day[i] >= r[0] && D.day[i] <= r[1]) months.add(D.month[i]);
    $('#active').textContent = 'Carico i testi di ' + months.size + ' mesi per la ricerca…';
    const loaded = new Map();
    await Promise.all([...months].map(mi => docs(mi).then(d => loaded.set(mi, d)).catch(() => {})));
    qRows = new Set();
    for (let i = 0; i < D.n; i++) {
      const d = loaded.get(D.month[i]); if (!d) continue;
      const k = D.row[i];
      if ((d.title[k] + ' ' + d.victim[k] + ' ' + d.summary[k]).toLowerCase().includes(q)) qRows.add(i);
    }
  }
  function countBy(idx, col) {
    const m = new Map();
    for (const i of idx) m.set(col[i], (m.get(col[i]) || 0) + 1);
    return m;
  }
  const top = (m, n, skipEmpty, dk) => [...m.entries()].filter(([k]) => !skipEmpty || DICT[dk][k]).sort((a, b) => b[1] - a[1]).slice(0, n);

  /* ---------------- intervalli temporali ---------------- */
  function gran(r) {
    if (V.gran !== 'auto') return V.gran;
    const len = r[1] - r[0] + 1;
    return len <= 92 ? 'day' : len <= 730 ? 'week' : 'month';
  }
  function bucketOf(d, g) {
    if (g === 'day') return d;
    if (g === 'week') return d - ((d + 3) % 7);          // lunedì (il giorno 0 dell'epoca è un giovedì)
    const x = dDate(d); return Math.floor(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 1) / DAY);
  }
  function nextBucket(b, g) {
    if (g === 'day') return b + 1;
    if (g === 'week') return b + 7;
    const x = dDate(b); return Math.floor(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 1) / DAY);
  }
  function bucketLabel(b, g) {
    if (g === 'month') return dDate(b).toLocaleDateString('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (g === 'week') return 'Settimana dal ' + fmtDay(b);
    return fmtDay(b);
  }

  /* ---------------- disegno: utilità ---------------- */
  function timeTicks(r) {
    const len = r[1] - r[0] + 1;
    return (d, i) => {
      const m = d.getUTCMonth();
      if (len <= 92) return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', timeZone: 'UTC' });
      if (len > 1100) return m === 0 || i === 0 ? String(d.getUTCFullYear()) : d.toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' });
      const mm = d.toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' });
      return m === 0 || i === 0 ? mm + '\n' + d.getUTCFullYear() : mm;
    };
  }
  const plotStyle = () => ({ background: 'transparent', color: css('--ink-2'), fontSize: '12px', fontFamily: 'system-ui,-apple-system,"Segoe UI",sans-serif', overflow: 'visible' });
  const width = el => Math.max(280, el.clientWidth || el.parentElement.clientWidth || 600);
  function mount(el, node, legendHtml) {
    el.innerHTML = legendHtml || '';
    if (node) el.appendChild(node);
  }
  function noLibs(el) { el.innerHTML = '<p class="msg">Grafico non disponibile: le librerie non sono ancora state scaricate su questo dispositivo (serve la rete la prima volta). I valori sono nella tabella qui sotto.</p>'; }
  function table(el, head, rows) {
    el.innerHTML = '<table><thead><tr>' + head.map((h, i) => `<th${i ? ' class="num"' : ''}>${esc(h)}</th>`).join('') + '</tr></thead><tbody>' +
      rows.map(r => '<tr>' + r.map((c, i) => `<td${i ? ' class="num"' : ''}>${esc(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
  }
  function onPick(node, fn) {
    // Plot espone in node.value l'elemento sotto il puntatore (mostrato dal tip)
    node.addEventListener('click', () => { if (node.value) fn(node.value); });
  }
  const legend = items => '<div class="legend">' + items.map(([lab, col]) => `<span><i style="--c:${col}"></i>${esc(lab)}</span>`).join('') + '</div>';

  /* ---------------- grafici ---------------- */
  function drawTrend(idx, r) {
    const el = $('#c-trend'), g = gran(r);
    const keys = V.color === 'sev' ? [1, 2, 3, 4, 5] : TYPE_ORDER.filter(t => DICT.type.includes(t));
    const keyOf = V.color === 'sev' ? i => D.sev[i] : i => DICT.type[D.type[i]];
    const colorOf = k => V.color === 'sev' ? css('--sev' + k) : css(TYPE_SLOT[k] || '--other');
    const labOf = k => V.color === 'sev' ? SEV[k] : (TYPE_LABEL[k] || k);
    const agg = new Map();
    for (const i of idx) {
      const b = bucketOf(D.day[i], g);
      let m = agg.get(b); if (!m) agg.set(b, m = new Map());
      const k = keyOf(i); m.set(k, (m.get(k) || 0) + 1);
    }
    const buckets = [];
    for (let b = bucketOf(r[0], g); b <= r[1]; b = nextBucket(b, g)) buckets.push(b);
    const rows = [], tbl = [];
    let max = 0, maxB = null;
    for (const b of buckets) {
      const m = agg.get(b) || new Map();
      const tot = [...m.values()].reduce((a, v) => a + v, 0);
      if (tot > max) { max = tot; maxB = b; }
      const tip = bucketLabel(b, g) + ' — ' + inc(tot) + keys.filter(k => m.get(k)).reverse().map(k => '\n' + fmtN(m.get(k)) + '  ' + labOf(k)).join('');
      for (const k of keys) if (m.get(k)) rows.push({ t: dDate(b), b, k, n: m.get(k), tip });
      tbl.push([bucketLabel(b, g), fmtN(tot)].concat(keys.map(k => fmtN(m.get(k) || 0))));
    }
    const gl = { day: 'giorno', week: 'settimana', month: 'mese' }[g];
    $('#trend-sub').textContent = `${inc(idx.length)} per ${gl}` + (maxB != null && max ? ` · picco: ${bucketLabel(maxB, g).toLowerCase()} (${fmtN(max)})` : '') + ' · tocca una barra per restringere il periodo';
    table($('#t-trend'), ['Periodo', 'Totale'].concat(keys.map(labOf)), tbl);
    if (!libsReady) return noLibs(el);
    const W = width(el);
    const starts = DICT.source.map((s, k) => ({ name: SRC_LABEL[s] || s, d: D.srcFirst[k] }))
      .filter(x => x.d > r[0] && x.d <= r[1]).map(x => ({ name: x.name, t: dDate(x.d) }));
    const node = Plot.plot({
      width: W, height: W < 520 ? 220 : 280, marginLeft: 40, marginRight: 8,
      style: plotStyle(),
      x: { type: 'utc', label: null, domain: [dDate(bucketOf(r[0], g)), dDate(nextBucket(bucketOf(r[1], g), g))], ticks: W < 520 ? 4 : 8, tickFormat: timeTicks(r) },
      y: { label: 'Incidenti', grid: true, nice: true, tickFormat: d => nf.format(d) },
      color: { domain: keys, range: keys.map(colorOf) },
      marks: [
        Plot.rectY(rows, {
          x: 't', interval: g === 'week' ? 'monday' : g, y: 'n', fill: 'k', order: keys,
          insetLeft: buckets.length > 120 ? 0 : 1, insetRight: buckets.length > 120 ? 0 : 1, insetTop: 0.5, insetBottom: 0.5,
          title: 'tip', tip: { fill: css('--surface'), stroke: css('--ring'), textPadding: 8 }
        }),
        Plot.ruleY([0], { stroke: css('--axis') }),
        Plot.ruleX(starts, { x: 't', stroke: css('--ink-2'), strokeWidth: 1, strokeOpacity: 0.6 })
      ]
    });
    onPick(node, d => {
      F.period = 'custom'; F.from = d.b; F.to = nextBucket(d.b, g) - 1;
      syncControls(); update();
    });
    mount(el, node, legend((V.color === 'sev' ? keys.slice().reverse() : keys).map(k => [labOf(k), colorOf(k)])));
  }

  function rankedBars(el, tEl, entries, { dim, color, colorFor, onClick, total, unit }) {
    const items = entries.map(([k, n]) => ({ k, n, label: label[dim](k) }));
    table(tEl, [{ type: 'Tipo', source: 'Fonte', country: 'Paese', region: 'Regione', province: 'Provincia', actor: 'Gruppo / attore', sector: 'Settore' }[dim], 'Incidenti', 'Quota'],
      items.map(d => [d.label, fmtN(d.n), pct(d.n, total).toLocaleString('it-IT') + '%']));
    if (!items.length) { el.innerHTML = '<p class="msg">Nessun dato con questi filtri.</p>'; return; }
    if (!libsReady) return noLibs(el);
    const W = width(el);
    const short = s => s.length > 26 ? s.slice(0, 25) + '…' : s;
    const longest = Math.max(...items.map(d => short(d.label).length));
    const node = Plot.plot({
      width: W, height: items.length * 26 + 30, marginLeft: Math.min(190, 12 + longest * 6.8), marginRight: 16,
      style: plotStyle(),
      x: { label: null, grid: true, nice: true, tickFormat: d => nf.format(d), ticks: W < 420 ? 3 : 5 },
      y: { label: null, domain: items.map(d => d.label), tickFormat: short },
      marks: [
        Plot.barX(items, {
          x: 'n', y: 'label', fill: colorFor ? d => colorFor(d.k) : color, insetTop: 3, insetBottom: 3, rx: 2,
          title: d => `${d.label}\n${inc(d.n)} · ${pct(d.n, total).toLocaleString('it-IT')}%`,
          tip: { fill: css('--surface'), stroke: css('--ring') }
        }),
        Plot.ruleX([0], { stroke: css('--axis') })
      ]
    });
    if (onClick) onPick(node, d => onClick(d.k));
    mount(el, node);
  }

  async function drawMap(idx) {
    const el = $('#c-map');
    const cnt = countBy(idx, D.country);
    let known = 0, none = 0;
    for (const [k, n] of cnt) { if (DICT.country[k]) known += n; else none += n; }
    $('#map-sub').textContent = `${inc(known)} con paese in ${fmtN([...cnt.keys()].filter(k => DICT.country[k]).length)} paesi · ${fmtN(none)} senza paese (es. violazioni globali)`;
    if (!libsReady) return noLibs(el);
    if (!world) {
      try { world = await getJSON(WORLD, 15000); } catch (e) { el.innerHTML = '<p class="msg">Confini dei paesi non disponibili offline: usa la classifica qui accanto.</p>'; return; }
    }
    const byN = new Map();   // ccn3 -> {iso, n}
    for (const [k, n] of cnt) {
      const iso = DICT.country[k]; if (!iso || !C[iso] || !C[iso].ccn3) continue;
      byN.set(C[iso].ccn3, { iso, n });
    }
    const feats = topojson.feature(world, world.objects.countries).features.filter(f => f.id !== '010'); // senza Antartide
    const max = Math.max(1, ...[...byN.values()].map(v => v.n));
    const W = width(el);
    const node = Plot.plot({
      width: W, height: Math.round(W * 0.5), projection: { type: 'equal-earth', domain: { type: 'FeatureCollection', features: feats } },
      style: plotStyle(),
      color: { type: 'sqrt', domain: [0, max], range: [css('--seq0'), css('--seq1')], interpolate: 'rgb' },
      marks: [
        Plot.geo(feats, { fill: css('--nodata'), stroke: css('--surface'), strokeWidth: 0.5 }),
        Plot.geo(feats.filter(f => byN.has(f.id)), Plot.centroid({
          fill: f => byN.get(f.id).n, stroke: css('--surface'), strokeWidth: 0.5,
          title: f => { const v = byN.get(f.id); return `${C[v.iso].it}\n${inc(v.n)} · ${pct(v.n, idx.length).toLocaleString('it-IT')}%`; },
          tip: { fill: css('--surface'), stroke: css('--ring') }
        }))
      ]
    });
    onPick(node, f => { const v = byN.get(f.id); if (v) setFilter('country', v.iso); });
    mount(el, node, `<div class="legend"><span>0</span><span class="ramp"></span><span>${inc(max)}</span><span>· grigio: nessun dato</span></div>`);
  }

  function drawCalendar(idx, r) {
    const el = $('#c-cal');
    const end = r[1], start = Math.max(r[0], end - 364);
    const cnt = new Map();
    for (const i of idx) { const d = D.day[i]; if (d >= start && d <= end) cnt.set(d, (cnt.get(d) || 0) + 1); }
    const days = [];
    const w0 = start - ((start + 3) % 7);
    let max = 0, maxD = null;
    for (let d = start; d <= end; d++) {
      const n = cnt.get(d) || 0;
      if (n > max) { max = n; maxD = d; }
      days.push({ d, n, w: Math.floor((d - w0) / 7), wd: (d + 3) % 7 });
    }
    $('#cal-sub').textContent = (r[1] - r[0] > 364 ? 'Ultimi 12 mesi del periodo · ' : '') + `giorno più intenso: ${maxD != null && max ? fmtDay(maxD) + ' (' + fmtN(max) + ')' : '—'} · data di pubblicazione o scoperta`;
    // tabella: per mese
    const bym = new Map();
    for (const x of days) { const k = isoDay(x.d).slice(0, 7); bym.set(k, (bym.get(k) || 0) + x.n); }
    table($('#t-cal'), ['Mese', 'Incidenti'], [...bym.entries()].map(([k, n]) => [k, fmtN(n)]));
    if (!libsReady) return noLibs(el);
    const W = width(el);
    const weeks = days.length ? days[days.length - 1].w + 1 : 1;
    const cell = Math.max(5, Math.min(16, Math.floor((W - 40) / weeks)));
    const WD = ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
    const node = Plot.plot({
      width: Math.min(W, 40 + weeks * cell), height: 7 * cell + 34, marginLeft: 34, marginTop: 4, marginBottom: 26,
      style: plotStyle(), padding: 0,
      x: { type: 'band', domain: d3.range(weeks), label: null, tickSize: 0,
        tickFormat: w => { const d = w0 + w * 7; const x = dDate(d); return x.getUTCDate() <= 7 ? x.toLocaleDateString('it-IT', { month: 'short', timeZone: 'UTC' }) : ''; } },
      y: { type: 'band', domain: d3.range(7), label: null, tickSize: 0, tickFormat: i => (i % 2 ? '' : WD[i]) },
      color: { type: 'sqrt', domain: [0, Math.max(1, max)], range: [css('--seq0'), css('--seq1')], interpolate: 'rgb' },
      marks: [
        Plot.cell(days, {
          x: 'w', y: 'wd', fill: d => d.n || null, inset: 1, rx: 1.5,
          title: d => `${fmtDay(d.d)}\n${inc(d.n)}`, tip: { fill: css('--surface'), stroke: css('--ring') }
        }),
        Plot.cell(days.filter(d => !d.n), { x: 'w', y: 'wd', fill: css('--nodata'), inset: 1, rx: 1.5 })
      ]
    });
    onPick(node, d => { F.period = 'custom'; F.from = d.d; F.to = d.d; syncControls(); update(); });
    mount(el, node, `<div class="legend"><span>0</span><span class="ramp"></span><span>${inc(max)} al giorno</span></div>`);
  }

  /* ---------------- indicatori e approfondimenti ---------------- */
  function stats(idx) {
    let gravi = 0, pwn = 0;
    for (const i of idx) { if (D.sev[i] >= 4) gravi++; pwn += D.pwn[i]; }
    const ctry = new Set(); for (const i of idx) if (DICT.country[D.country[i]]) ctry.add(D.country[i]);
    return { n: idx.length, gravi, pwn, countries: ctry.size };
  }
  function delta(a, b, kind) {
    if (kind === 'pp') { const d = Math.round((a - b) * 10) / 10; return (d > 0 ? '▲ +' : d < 0 ? '▼ ' : '= ') + d.toLocaleString('it-IT') + ' punti'; }
    if (!b) return a ? '▲ nuovo' : '=';
    const p = Math.round((a - b) / b * 100);
    return (p > 0 ? '▲ +' : p < 0 ? '▼ ' : '= ') + p + '%';
  }
  function drawKpis(idx, idxCmp, prevIdx, r, excluded) {
    const s = stats(idx), sc = stats(idxCmp), p = stats(prevIdx);
    const len = r[1] - r[0] + 1;
    const vs = `rispetto ai ${fmtN(len)} giorni precedenti` + (excluded.length ? ' (a parità di fonti)' : '');
    const topActor = top(countBy(idx, D.actor), 1, true, 'actor')[0];
    const k = [
      ['Incidenti', fmtN(s.n), `<b>${delta(sc.n, p.n)}</b> ${vs}`],
      ['Gravità alta o critica', fmtN(s.gravi), `${pct(s.gravi, s.n).toLocaleString('it-IT')}% del totale · <b>${delta(pct(sc.gravi, sc.n), pct(p.gravi, p.n), 'pp')}</b>`],
      ['Paesi colpiti', fmtN(s.countries), `<b>${delta(sc.countries, p.countries)}</b> ${vs}`],
      ['Gruppo più attivo', topActor ? esc(DICT.actor[topActor[0]]) : '—', topActor ? `${fmtN(topActor[1])} rivendicazioni o citazioni` : 'nessun attore indicato', 'small'],
      ['Account esposti', s.pwn ? fmtBig(s.pwn) : '—', s.pwn ? `violazioni catalogate da HIBP · <b>${delta(s.pwn, p.pwn)}</b>` : 'nessuna violazione HIBP nel periodo']
    ];
    $('#kpis').innerHTML = k.map(([t, v, d, cls]) => `<div class="kpi"><div class="k">${esc(t)}</div><div class="v${cls ? ' ' + cls : ''}">${v}</div><div class="d">${d}</div></div>`).join('');
  }

  function insights(idx, idxCmp, prevIdx, r, excluded) {
    const out = [];
    const len = r[1] - r[0] + 1;
    const s = idx.length, sc = idxCmp.length, p = prevIdx.length;
    if (s) {
      const ch = p ? Math.round((sc - p) / p * 100) : null;
      out.push({ t: 'Volume', h: ch == null ? `${inc(s)}` : `${ch >= 0 ? '+' : ''}${ch}% di incidenti`,
        x: !sc && !p ? 'Nessuna fonte copre anche il periodo precedente: il confronto non è possibile.' : excluded.length
          ? `${fmtN(sc)} contro ${fmtN(p)} nei ${fmtN(len)} giorni precedenti, contando solo le fonti presenti in entrambi i periodi (escluse: ${excluded.join(', ')}).`
          : `${fmtN(s)} nel periodo contro ${fmtN(p)} nei ${fmtN(len)} giorni precedenti.` });
    }
    const mover = (dim, minCur, title, filterKey) => {
      const a = countBy(idxCmp, D[dim]), b = countBy(prevIdx, D[dim]);
      let best = null;
      for (const [k, n] of a) {
        if (!DICT[dim][k] || n < minCur) continue;
        const inc = n - (b.get(k) || 0);
        if (inc > 0 && (!best || inc > best.inc)) best = { k, n, prev: b.get(k) || 0, inc };
      }
      if (best) out.push({
        t: title, h: label[dim](best.k), x: `${inc(best.n)} contro ${fmtN(best.prev)} nel periodo precedente (+${fmtN(best.inc)}).`,
        go: () => setFilter(filterKey, DICT[dim][best.k])
      });
    };
    if (!F.country) mover('country', 5, 'Paese in maggiore crescita', 'country');
    if (!F.actor) {
      const a = countBy(idxCmp, D.actor), b = countBy(prevIdx, D.actor);
      const fresh = [...a.entries()].filter(([k, n]) => DICT.actor[k] && n >= 3 && !b.get(k)).sort((x, y) => y[1] - x[1])[0];
      if (fresh) out.push({ t: 'Gruppo emergente', h: DICT.actor[fresh[0]], x: `${fmtN(fresh[1])} rivendicazioni, assente nel periodo precedente.`, go: () => setFilter('actor', DICT.actor[fresh[0]]) });
      else mover('actor', 3, 'Gruppo in maggiore crescita', 'actor');
    }
    if (!F.type) mover('type', 5, 'Tipo in maggiore crescita', 'type');
    // Italia
    const it = DICT.country.indexOf('IT');
    if (it >= 0 && (!F.country || F.country === 'IT')) {
      const byC = top(countBy(idx, D.country), 500, true, 'country');
      const pos = byC.findIndex(([k]) => k === it);
      const nIt = pos >= 0 ? byC[pos][1] : 0;
      if (nIt) {
        const sub = idx.filter(i => D.country[i] === it);
        const ts = top(countBy(sub, D.sector), 1, true, 'sector')[0], ta = top(countBy(sub, D.actor), 1, true, 'actor')[0];
        out.push({ t: 'Italia', h: F.country === 'IT' ? `${inc(nIt)}` : `${pos + 1}° paese per incidenti`,
          x: `${inc(nIt)} (${pct(nIt, s).toLocaleString('it-IT')}%)` + (ts ? `; settore più colpito: ${DICT.sector[ts[0]]}` : '') + (ta ? `; gruppo più attivo: ${DICT.actor[ta[0]]}` : '') + '.',
          go: F.country ? null : () => setFilter('country', 'IT') });
      }
    }
    if (!F.sector) {
      const ts = top(countBy(idx, D.sector), 1, true, 'sector')[0];
      if (ts) {
        const sub = idx.filter(i => D.sector[i] === ts[0]);
        const g = sub.filter(i => D.sev[i] >= 4).length;
        out.push({ t: 'Settore più colpito', h: DICT.sector[ts[0]], x: `${inc(ts[1])} con settore indicato; ${pct(g, sub.length).toLocaleString('it-IT')}% di gravità alta o critica.`, go: () => setFilter('sector', DICT.sector[ts[0]]) });
      }
    }
    if (s) {
      let unv = 0, ai = 0, noC = 0, rw = 0;
      const rwId = DICT.source.indexOf('ransomware');
      for (const i of idx) { unv += D.unv[i]; ai += D.ai[i]; if (!DICT.country[D.country[i]]) noC++; if (D.source[i] === rwId) rw++; }
      out.push({ t: 'Qualità dei dati', h: `${pct(noC, s).toLocaleString('it-IT')}% senza paese`,
        x: `${pct(rw, s).toLocaleString('it-IT')}% sono rivendicazioni ransomware non verificate; ${pct(ai, s).toLocaleString('it-IT')}% valutati da Claude, il resto con le regole.` });
    }
    $('#insights').innerHTML = out.length ? out.map((o, n) => `<li>${o.go ? `<button data-n="${n}">` : '<div>'}<div class="t">${esc(o.t)}</div><div class="h">${esc(o.h)}</div><div class="x">${esc(o.x)}</div>${o.go ? '</button>' : '</div>'}</li>`).join('') : '<li>Nessun dato con questi filtri.</li>';
    $('#insights').onclick = e => { const b = e.target.closest('button[data-n]'); if (b && out[+b.dataset.n].go) out[+b.dataset.n].go(); };
  }

  /* ---------------- elenco e dettaglio ---------------- */
  function sortedList(idx) {
    return idx.slice().sort((a, b) => D.day[b] - D.day[a] || D.sev[b] - D.sev[a]);
  }
  async function drawList(idx) {
    const list = sortedList(idx).slice(0, V.shown);
    $('#list-sub').textContent = `${inc(idx.length)} · i più recenti per primi`;
    const tb = $('#list tbody');
    const sevCell = i => `<span class="sev"><i style="--c:${css('--sev' + D.sev[i])}"></i>${esc(SEV[D.sev[i]])}</span>`;
    tb.innerHTML = list.map(i => `<tr data-i="${i}"><td class="when">${esc(fmtDay(D.day[i]))}</td><td>${sevCell(i)}</td><td>${esc(label.type(D.type[i]))}</td><td>${esc(label.country(D.country[i]) + (D.province[i] && DICT.province[D.province[i]] ? ' · ' + DICT.province[D.province[i]] : ''))}</td><td class="ttl" data-t="${i}">…</td></tr>`).join('') ||
      '<tr><td colspan="5">Nessun incidente con questi filtri.</td></tr>';
    $('#more').hidden = idx.length <= V.shown;
    const months = [...new Set(list.map(i => D.month[i]))];
    await Promise.all(months.map(mi => docs(mi).then(d => {
      for (const i of list) if (D.month[i] === mi) {
        const c = tb.querySelector(`[data-t="${i}"]`);
        if (c) c.textContent = d.title[D.row[i]] || d.victim[D.row[i]] || '(senza titolo)';
      }
    }).catch(() => {
      for (const i of list) if (D.month[i] === mi) { const c = tb.querySelector(`[data-t="${i}"]`); if (c) c.textContent = '(testo non disponibile offline)'; }
    })));
  }
  async function openDetail(i) {
    let d = null;
    try { d = await docs(D.month[i]); } catch (e) { /* offline */ }
    const k = D.row[i];
    const title = d ? (d.title[k] || d.victim[k]) : '(testo non disponibile offline)';
    const recent = today() - D.day[i] <= 30;
    $('#d-body').innerHTML = `
      <div class="sev"><i style="--c:${css('--sev' + D.sev[i])}"></i>${esc(SEV[D.sev[i]])} · ${D.sev[i]}/5${D.ai[i] ? ' (valutazione AI; regole: ' + D.sevRule[i] + '/5)' : ''}</div>
      <h2 id="d-title">${esc(title)}</h2>
      ${d && d.summary[k] ? `<p>${esc(d.summary[k])}</p>` : ''}
      ${d && d.reason[k] ? `<p class="sub">Motivazione: ${esc(d.reason[k])}</p>` : ''}
      <dl class="kv">
        <dt>Data</dt><dd>${esc(fmtDay(D.day[i]))}</dd>
        <dt>Tipo</dt><dd>${esc(label.type(D.type[i]))}</dd>
        <dt>Paese</dt><dd>${esc(label.country(D.country[i]))}</dd>
        ${DICT.region[D.region[i]] ? `<dt>Regione</dt><dd>${esc(DICT.region[D.region[i]])}</dd>` : ''}
        ${DICT.province[D.province[i]] ? `<dt>Provincia</dt><dd>${esc(DICT.province[D.province[i]])}</dd>` : ''}
        ${d && d.victim[k] ? `<dt>Vittima</dt><dd>${esc(d.victim[k])}</dd>` : ''}
        ${DICT.actor[D.actor[i]] ? `<dt>Attore</dt><dd>${esc(DICT.actor[D.actor[i]])}</dd>` : ''}
        ${DICT.sector[D.sector[i]] ? `<dt>Settore</dt><dd>${esc(DICT.sector[D.sector[i]])}</dd>` : ''}
        ${D.pwn[i] ? `<dt>Account</dt><dd>${esc(fmtN(D.pwn[i]))}</dd>` : ''}
        <dt>Origine</dt><dd>${esc(label.source(D.source[i]))}${DICT.outlet[D.outlet[i]] ? ' · ' + esc(DICT.outlet[D.outlet[i]]) : ''} · ${fmtN(D.nsrc[i])} fonti</dd>
      </dl>
      <div class="links">
        ${d && d.url[k] ? `<a class="btn" href="${esc(safeUrl(d.url[k]))}" target="_blank" rel="noopener noreferrer">Apri la fonte</a>` : ''}
        ${recent && d ? `<a class="btn ghost" href="../index.html?inc=${encodeURIComponent(d.id[k])}#lista">Apri nelle notizie in tempo reale</a>` : ''}
      </div>`;
    $('#sheet').hidden = false;
    $('#sheet .close').focus();
  }
  $('#list').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) openDetail(+tr.dataset.i); });
  $('#more').addEventListener('click', () => { V.shown += 50; drawList(cur.idx); });
  $('#sheet').addEventListener('click', e => { if (e.target.closest('[data-close]')) $('#sheet').hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#sheet').hidden = true; });

  async function downloadCsv() {
    const idx = sortedList(cur.idx);
    toast('Preparo il CSV di ' + fmtN(idx.length) + ' righe…');
    const months = [...new Set(idx.map(i => D.month[i]))];
    const loaded = new Map();
    await Promise.all(months.map(mi => docs(mi).then(d => loaded.set(mi, d)).catch(() => {})));
    const q = v => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const head = ['id', 'data', 'gravita', 'gravita_regole', 'tipo', 'fonte', 'paese', 'attore', 'settore', 'account', 'titolo', 'vittima', 'url', 'regione', 'provincia'];
    const lines = [head.join(',')].concat(idx.map(i => {
      const d = loaded.get(D.month[i]), k = D.row[i];
      return [d ? d.id[k] : '', isoDay(D.day[i]), D.sev[i], D.sevRule[i], DICT.type[D.type[i]], DICT.source[D.source[i]], DICT.country[D.country[i]],
        DICT.actor[D.actor[i]], DICT.sector[D.sector[i]], D.pwn[i] || '', d ? d.title[k] : '', d ? d.victim[k] : '', d ? d.url[k] : '', DICT.region[D.region[i]], DICT.province[D.province[i]]].map(q).join(',');
    }));
    const blob = new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `yacin-storico-${isoDay(cur.r[0])}_${isoDay(cur.r[1])}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  $('#dl-filtered').addEventListener('click', () => downloadCsv().catch(e => toast('CSV non creato: ' + e.message)));

  /* ---------------- controlli e stato nell'URL ---------------- */
  function setFilter(k, v) { F[k] = F[k] === v ? '' : v; V.shown = 25; syncControls(); update(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  function countryCode(v) {
    v = String(v || '').trim(); if (!v) return '';
    if (/^[A-Za-z]{2}$/.test(v) && C[v.toUpperCase()]) return v.toUpperCase();
    const l = v.toLowerCase();
    for (const k in C) if (C[k].it.toLowerCase() === l || C[k].en.toLowerCase() === l) return k;
    return null;
  }
  function syncControls() {
    $('#f-period').value = F.period;
    $('#custom-range').hidden = F.period !== 'custom';
    const r = D.n ? range() : null;
    if (r) { $('#f-from').value = isoDay(r[0]); $('#f-to').value = isoDay(r[1]); }
    document.querySelectorAll('#f-sev .chip').forEach(b => b.setAttribute('aria-pressed', F.sev.has(+b.dataset.s)));
    $('#f-type').value = F.type; $('#f-src').value = F.src;
    $('#f-country').value = F.country ? (C[F.country] ? C[F.country].it : F.country) : '';
    $('#f-region').value = F.region; $('#f-province').value = F.province;
    $('#f-actor').value = F.actor; $('#f-sector').value = F.sector; $('#f-q').value = F.q;
    $('#f-gran').value = V.gran;
    document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.color === V.color));
  }
  function writeHash() {
    const p = new URLSearchParams();
    if (F.period !== '365') p.set('p', F.period);
    if (F.period === 'custom' && D.n) { const r = range(); p.set('da', isoDay(r[0])); p.set('a', isoDay(r[1])); }
    if (F.sev.size < 5) p.set('g', [...F.sev].sort().join(''));
    for (const [k, n] of HASH_KEYS) if (F[k]) p.set(n, F[k]);
    if (V.gran !== 'auto') p.set('int', V.gran);
    if (V.color !== 'sev') p.set('col', V.color);
    const h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get('p')) F.period = p.get('p');
    const toDay = s => s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Math.floor(Date.parse(s + 'T00:00:00Z') / DAY) : null;
    F.from = toDay(p.get('da')); F.to = toDay(p.get('a'));
    if (p.get('g')) F.sev = new Set([...p.get('g')].map(Number).filter(x => x >= 1 && x <= 5));
    for (const [k, n] of HASH_KEYS) F[k] = p.get(n) || '';
    V.gran = p.get('int') || 'auto'; V.color = p.get('col') === 'type' ? 'type' : 'sev';
  }
  function activeText() {
    const parts = [];
    if (F.type) parts.push(TYPE_LABEL[F.type] || F.type);
    if (F.src) parts.push(SRC_LABEL[F.src] || F.src);
    if (F.country) parts.push(C[F.country] ? C[F.country].it : F.country);
    if (F.region) parts.push(F.region);
    if (F.province) parts.push('provincia di ' + F.province);
    if (F.actor) parts.push(F.actor);
    if (F.sector) parts.push(F.sector);
    if (F.q) parts.push('“' + F.q + '”');
    if (F.sev.size < 5) parts.push('gravità ' + [...F.sev].sort().map(s => SEV[s].toLowerCase()).join(', '));
    const r = range();
    $('#active').innerHTML = `Periodo: ${esc(fmtDay(r[0]))} – ${esc(fmtDay(r[1]))}` + (parts.length ? ' · Filtri: ' + parts.map(esc).join(' · ') + ' <button type="button" id="clear">azzera</button>' : '');
    const b = $('#clear'); if (b) b.onclick = reset;
  }
  function reset() { Object.assign(F, { period: '365', from: null, to: null, sev: new Set([1, 2, 3, 4, 5]), type: '', src: '', country: '', region: '', province: '', actor: '', sector: '', q: '' }); V.gran = 'auto'; V.shown = 25; syncControls(); update(); }

  function bindControls() {
    $('#f-sev').innerHTML = [5, 4, 3, 2, 1].map(s => `<button type="button" class="chip" data-s="${s}" aria-pressed="true" style="--c:var(--sev${s})"><i></i>${esc(SEV[s])}</button>`).join('');
    $('#f-sev').addEventListener('click', e => {
      const b = e.target.closest('.chip'); if (!b) return;
      const s = +b.dataset.s;
      if (F.sev.size === 5) F.sev = new Set([s]);
      else if (F.sev.has(s)) { F.sev.delete(s); if (!F.sev.size) F.sev = new Set([1, 2, 3, 4, 5]); }
      else F.sev.add(s);
      syncControls(); update();
    });
    $('#f-period').addEventListener('change', e => {
      F.period = e.target.value;
      if (F.period === 'custom' && F.from == null) { const r = range(); F.from = r[0]; F.to = r[1]; }
      syncControls(); update();
    });
    const dayOf = v => v ? Math.floor(Date.parse(v + 'T00:00:00Z') / DAY) : null;
    $('#f-from').addEventListener('change', e => { F.from = dayOf(e.target.value); update(); });
    $('#f-to').addEventListener('change', e => { F.to = dayOf(e.target.value); update(); });
    $('#f-type').addEventListener('change', e => { F.type = e.target.value; update(); });
    $('#f-src').addEventListener('change', e => { F.src = e.target.value; update(); });
    $('#f-country').addEventListener('change', e => {
      const c = countryCode(e.target.value);
      if (c === null) { toast('Paese non trovato nell’archivio.'); return; }
      F.country = c; update();
    });
    $('#f-region').addEventListener('change', e => { F.region = e.target.value; update(); });
    $('#f-province').addEventListener('change', e => { F.province = e.target.value; update(); });
    $('#f-actor').addEventListener('change', e => { F.actor = e.target.value.trim(); update(); });
    $('#f-sector').addEventListener('change', e => { F.sector = e.target.value.trim(); update(); });
    let qt; $('#f-q').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { F.q = e.target.value.trim(); update(); }, 400); });
    $('#f-gran').addEventListener('change', e => { V.gran = e.target.value; update(); });
    document.querySelector('.seg').addEventListener('click', e => { const b = e.target.closest('button[data-color]'); if (b) { V.color = b.dataset.color; syncControls(); update(); } });
    $('#f-reset').addEventListener('click', reset);
  }
  function fillLists() {
    $('#f-type').insertAdjacentHTML('beforeend', TYPE_ORDER.filter(t => DICT.type.includes(t)).map(t => `<option value="${esc(t)}">${esc(TYPE_LABEL[t] || t)}</option>`).join(''));
    $('#f-src').insertAdjacentHTML('beforeend', DICT.source.map(s => `<option value="${esc(s)}">${esc(SRC_LABEL[s] || s)}</option>`).join(''));
    for (const k of ['region', 'province']) $('#f-' + k).insertAdjacentHTML('beforeend', DICT[k].filter(Boolean).sort((a, b) => a.localeCompare(b, 'it')).map(v => `<option>${esc(v)}</option>`).join(''));
    const all = [...Array(D.n).keys()];
    const opts = (dim, n) => top(countBy(all, D[dim]), n, true, dim).map(([k]) => `<option value="${esc(dim === 'country' ? label.country(k) : DICT[dim][k])}">`).join('');
    $('#dl-country').innerHTML = opts('country', 300);
    $('#dl-actor').innerHTML = opts('actor', 400);
    $('#dl-sector').innerHTML = opts('sector', 200);
  }

  /* ---------------- ciclo di aggiornamento ---------------- */
  let busy = 0;
  async function update() {
    if (!D.n) return;
    const my = ++busy;
    $('#main').classList.add('loading');
    const r = range();
    if (F.q) await prepareSearch([Math.min(r[0], r[0] - (r[1] - r[0] + 1)), r[1]]); else qRows = null;
    if (my !== busy) return;
    const idx = filtered(r);
    const len = r[1] - r[0] + 1;
    // confronto col periodo precedente solo sulle fonti già presenti all'inizio di quel periodo:
    // altrimenti l'arrivo di una fonte nuova sembrerebbe un aumento degli incidenti
    const okSrc = new Set(D.srcFirst.map((f, k) => f <= r[0] - len ? k : -1).filter(k => k >= 0));
    const cmp = list => list.filter(i => okSrc.has(D.source[i]));
    const prevIdx = cmp(filtered([r[0] - len, r[0] - 1]));
    const idxCmp = cmp(idx);
    const excluded = DICT.source.filter((s, k) => !okSrc.has(k) && idx.some(i => D.source[i] === k)).map(s => SRC_LABEL[s] || s);
    cur = { idx, r, excluded };
    writeHash(); activeText();
    drawKpis(idx, idxCmp, prevIdx, r, excluded);
    drawTrend(idx, r);
    insights(idx, idxCmp, prevIdx, r, excluded);
    $('#cover').textContent = 'Copertura: ' + DICT.source.map((s, k) => (SRC_LABEL[s] || s) + ' dal ' + fmtDay(D.srcFirst[k])).join(' · ') +
      '. Le linee verticali segnano l\u2019ingresso di una fonte nel periodo: gli aumenti dopo quelle date dipendono anche dalla copertura.';
    const tc = countBy(idx, D.type);
    rankedBars($('#c-type'), $('#t-type'), TYPE_ORDER.map(t => DICT.type.indexOf(t)).filter(k => k >= 0 && tc.get(k)).map(k => [k, tc.get(k)]).sort((a, b) => b[1] - a[1]),
      { dim: 'type', colorFor: k => css(TYPE_SLOT[DICT.type[k]] || '--other'), onClick: k => setFilter('type', DICT.type[k]), total: idx.length });
    rankedBars($('#c-src'), $('#t-src'), top(countBy(idx, D.source), 10, false, 'source'),
      { dim: 'source', color: css('--s1'), onClick: k => setFilter('src', DICT.source[k]), total: idx.length });
    rankedBars($('#c-country'), $('#t-country'), top(countBy(idx, D.country), 15, true, 'country'),
      { dim: 'country', color: css('--s1'), onClick: k => setFilter('country', DICT.country[k]), total: idx.length });
    rankedBars($('#c-region'), $('#t-region'), top(countBy(idx, D.region), 20, true, 'region'),
      { dim: 'region', color: css('--s1'), onClick: k => setFilter('region', DICT.region[k]), total: idx.length });
    rankedBars($('#c-province'), $('#t-province'), top(countBy(idx, D.province), 20, true, 'province'),
      { dim: 'province', color: css('--s1'), onClick: k => setFilter('province', DICT.province[k]), total: idx.length });
    rankedBars($('#c-actor'), $('#t-actor'), top(countBy(idx, D.actor), 15, true, 'actor'),
      { dim: 'actor', color: css('--s1'), onClick: k => setFilter('actor', DICT.actor[k]), total: idx.length });
    rankedBars($('#c-sector'), $('#t-sector'), top(countBy(idx, D.sector), 12, true, 'sector'),
      { dim: 'sector', color: css('--s1'), onClick: k => setFilter('sector', DICT.sector[k]), total: idx.length });
    drawCalendar(idx, r);
    await drawMap(idx);
    drawList(idx);
    $('#main').classList.remove('loading');
  }

  /* ---------------- avvio ---------------- */
  async function start() {
    bindControls();
    readHash();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    const libs = (async () => { for (const s of LIBS) await loadScript(s); libsReady = true; })().catch(() => { libsReady = false; });
    try {
      const rows = await getJSON('../countries.json', 8000);
      for (const [code, en, it, , , , , ccn3] of rows) C[code] = { en, it, ccn3: ccn3 || '' };
    } catch (e) { /* senza nomi dei paesi si mostrano i codici */ }
    try {
      INDEX = await getJSON(BASE + 'index.json', 10000);
      TYPE_LABEL = INDEX.types || {};
      const files = await Promise.all(INDEX.years.map(y => getJSON(BASE + 'facts-' + y.y + '.json', 20000)));
      ingest(files);
    } catch (e) {
      $('#meta').textContent = 'Archivio non disponibile: ' + (navigator.onLine ? 'il backend non ha ancora pubblicato i dati storici.' : 'sei offline e l’archivio non è ancora stato salvato su questo dispositivo.');
      $('#main').innerHTML = '<section class="card"><p class="msg">Nessun dato da mostrare. L’archivio storico viene creato dal workflow di GitHub Actions alla prima esecuzione.</p></section>';
      return;
    }
    $('#meta').textContent = `${inc(D.n)} dal ${fmtDay(D.minDay)} · aggiornato ${new Date(INDEX.generated).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' })}` + (navigator.onLine ? '' : ' · offline');
    fillLists();
    syncControls();
    await update();          // indicatori, tabelle e approfondimenti subito
    await libs;              // poi i grafici, appena le librerie sono pronte
    if (libsReady) update(); else toast('Grafici non disponibili offline: i dati sono nelle tabelle.');
    // ridisegno solo quando cambia la larghezza (l'altezza cambia a ogni disegno)
    let rt, lastW = $('#main').clientWidth;
    new ResizeObserver(() => {
      const w = $('#main').clientWidth; if (w === lastW) return; lastW = w;
      clearTimeout(rt); rt = setTimeout(() => libsReady && update(), 250);
    }).observe($('#main'));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => update());
    window.addEventListener('hashchange', () => { readHash(); syncControls(); update(); });
  }
  start();
}
