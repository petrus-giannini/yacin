/*
 * yacin — test della fonte ransomNews. Esecuzione: node --test
 *
 * Copyright (C) 2026 Pietro Giannini
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
globalThis.self = globalThis;
require('../core.js');
const Y = globalThis.YACIN, I = Y.internals;
Y.loadCountries(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'countries.json'), 'utf8')));
const H = require('./history.cjs');

const DAY = 864e5, ALL = { lookbackDays: 36500 };
const it = t => new Date(t).toISOString().slice(0, 10).split('-').reverse().join('/');
const today = Date.now();
const claim = o => Object.assign({ id: '00001', uid: '2026-00001', data: it(today - DAY), vittima: 'Acme Meccanica S.R.L.', gruppo: 'lockbit5', link: 'acmemeccanica.it', provincia: 'Milano', regione: 'Lombardia', dati_gb: 0, note: '' }, o);
const press = o => Object.assign({ id: '#00007', data: it(today - DAY), vittima: 'Acme Meccanica S.P.A.', link: 'acmemeccanica.it', provincia: 'Milano', regione: 'Lombardia', fonte: 'https://www.esempio.it/cronaca/attacco-hacker-acme', note: 'Confermato: SI | Attribuito a: —' }, o);
const rw = o => Y.finalize(Object.assign({ id: 'rw-1', source: 'ransomware', title: 'x', victim: 'Acme Meccanica', actor: 'LockBit5', date: today - DAY, country: 'IT', countryHow: 'fonte', type: 'ransomware', sector: 'Manufacturing', summary: 'testo', sources: [{ name: 'ransomware.live', url: 'https://www.ransomware.live/id/1' }] }, o));
const rn = o => I.ransomnewsToIncidents([claim(o)], ALL)[0];
const rp = o => I.ransomnewsPressToIncidents([press(o)], ALL)[0];

test('date italiane', () => {
  assert.equal(I.parseItDate('02/01/2026'), Date.UTC(2026, 0, 2));
  assert.equal(I.parseItDate('09/2023'), Date.UTC(2023, 8, 1));
  for (const x of ['31/02/2026', '2026-01-02', '', null, '13/2026']) assert.equal(I.parseItDate(x), null);
});

test('rivendicazione: campi, provincia e regione normalizzate', () => {
  const i = rn({ provincia: 'Pordedone', regione: 'Friuli Venezia Giulia', dati_gb: 3.48 });
  assert.equal(i.id, 'rn-2026-00001');
  assert.deepEqual([i.country, i.province, i.region, i.dataGb], ['IT', 'Pordenone', 'Friuli-Venezia Giulia', 3.48]);
  assert.match(i.summary, /3,48 GB/);
  const u = rn({ provincia: 'Sconosciuta', regione: 'Sconosciuta', vittima: 'td***up (Target senza nome)' });
  assert.deepEqual([u.province, u.region, u.unverified], ['', '', true]);
});

test('stampa: fonte testuale, attribuzione e conferma', () => {
  const a = rp({ fonte: 'Comunicazione ai sensi dell\'art. 34 GDPR' });
  assert.equal(a.url, 'https://ransomnews.github.io/RedACT/press.html##00007');
  assert.equal(a.actor, ''); assert.equal(a.confirmed, true);
  const b = rp({ note: 'Confermato: NO | Attribuito a: INC Ransom' });
  assert.deepEqual([b.actor, b.unverified, b.type], ['INC Ransom', true, 'ransomware']);
});

test('riconoscimento dello stesso attacco', () => {
  assert.ok(I.sameClaim(rw(), rn()));
  assert.ok(I.sameClaim(rw({ victim: 'acmemeccanica.com' }), rn()), 'dominio con altro suffisso');
  assert.ok(I.sameClaim(rw({ victim: 'Acme' }), rn()) , 'nome abbreviato, stesso gruppo');
  assert.ok(!I.sameClaim(rw({ actor: 'qilin' }), rn()), 'gruppo diverso');
  assert.ok(!I.sameClaim(rw({ date: today - 40 * DAY }), rn()), 'date lontane');
  assert.ok(!I.sameClaim(rw({ country: 'FR' }), rn()), 'altro paese');
  assert.ok(!I.sameClaim(rn(), rn({ uid: '2026-00002' })), 'mai dentro la stessa fonte');
  assert.ok(I.sameClaim(rn(), rp()));
  assert.ok(!I.sameClaim(rn({ vittima: 'Comune di Prato', link: 'comune.prato.it' }), rp({ vittima: 'Comune di Pistoia', link: 'comune.pistoia.it' })));
});

test('merge: un solo incidente, qualunque fonte arrivi prima', () => {
  const cfg = { lookbackDays: 30 };
  for (const order of [[rw(), rn(), rp()], [rn(), rw(), rp()], [rp(), rn(), rw()]]) {
    const { list, added } = I.merge([], order, cfg);
    assert.equal(list.length, 1); assert.equal(added.length, 1);
    assert.deepEqual([list[0].province, list[0].region, list[0].sector, list[0].confirmed], ['Milano', 'Lombardia', 'Manufacturing', true]);
    assert.ok(list[0].sources.length >= 4);
    const again = I.merge(list, [rw(), rn(), rp()], cfg);
    assert.equal(again.list.length, 1); assert.equal(again.added.length, 0);
    assert.equal(again.list[0].province, 'Milano');
  }
});

test('archivio storico: nessun doppione e nessuna riscrittura a vuoto', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yacin-'));
  assert.equal(H.update(dir, [rw(), rn(), rp()], Y).total, 1);
  const r = H.update(dir, [rw(), rn(), rp()], Y);
  assert.deepEqual([r.total, r.inserted, r.changed], [1, 0, 0]);
  const c = H.columnar([...r.byId.values()]);
  assert.equal(c.dicts.region[c.cols.region[0]], 'Lombardia');
  assert.equal(c.dicts.province[c.cols.province[0]], 'Milano');
  fs.rmSync(dir, { recursive: true });
});

test('file dell\'anno nuovo non ancora pubblicato; altri errori segnalati', async () => {
  const lookback = Math.ceil((today - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / DAY) + 5; // attraversa capodanno
  const y = new Date().getUTCFullYear();
  const answer = missing => async url => {
    if (missing && url.includes('anno/' + y)) return { ok: false, status: missing };
    return { ok: true, status: 200, text: async () => JSON.stringify({ records: url.includes('press') ? [press()] : url.includes('anno/' + (y - 1)) ? [claim({ data: it(Date.UTC(y - 1, 11, 31)) })] : [claim({ uid: 'b' })] }) };
  };
  globalThis.YACIN_FETCH = answer(404);
  assert.equal((await I.fetchRansomnews({ lookbackDays: lookback })).length, 2);
  globalThis.YACIN_FETCH = answer(403);
  await assert.rejects(I.fetchRansomnews({ lookbackDays: lookback }), /403/);
  delete globalThis.YACIN_FETCH;
});

test('la pagina stampa di ransomNews non conta come conferma in più', () => {
  const cw = Y.finalize({ id: 'cw-1', source: 'cyberwatch', title: 'x', victim: 'Acme Meccanica', date: today, country: 'IT', type: 'breach', sources: [{ name: 'Cyberwatch', url: 'https://altro.it/a' }] });
  const before = cw.severity;
  assert.ok(I.sameClaim(cw, rp()));
  assert.equal(I.enrichClaim(cw, rp()).severity, before);
  assert.equal(cw.sources.length, 3);
});

test('niente alert per i casi vecchi di ransomNews', () => {
  assert.equal(I.isFresh(rn()), true);
  assert.equal(I.isFresh(rn({ data: it(today - 20 * DAY) })), false);
  assert.match(Y.alertText(rn()).body, /Italia \(Milano\)/);
});
