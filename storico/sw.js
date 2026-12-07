/*
 * yacin storico — service worker: avvio immediato dalla cache, dati con tempo massimo, uso offline.
 * Copyright (C) 2026 Pietro
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
const CACHE = 'yacin-storico-v1';
const SHELL = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest', '../countries.json', '../icons/icon.svg', '../icons/icon-192.png', '../icons/icon-512.png'];
const LIBS = [
  'https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js',
  'https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.19/dist/plot.umd.min.js',
  'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js',
  'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    await Promise.all(LIBS.map(u => c.add(new Request(u, { mode: 'cors' })).catch(() => {})));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('yacin-storico-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

function timedFetch(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(r => { clearTimeout(t); resolve(r); }, err => { clearTimeout(t); reject(err); });
  });
}
async function put(req, res) { try { await (await caches.open(CACHE)).put(req, res); } catch (e) { /* quota */ } }

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  const own = u.origin === self.location.origin;
  if (own && u.pathname.includes('/data/history/')) {
    // archivio: rete (max 10 s) per avere l'ultima versione, altrimenti la copia salvata.
    // i CSV non si mettono in cache (grandi, servono solo online)
    if (u.pathname.endsWith('.csv')) return;
    e.respondWith(timedFetch(e.request, 10000).then(r => { if (r.ok) put(e.request, r.clone()); return r; })
      .catch(async () => (await caches.match(e.request)) || Response.error()));
  } else if (own) {
    // app: dalla cache subito, aggiornamento in background
    e.respondWith((async () => {
      const cached = await caches.match(e.request, { ignoreSearch: true });
      const update = timedFetch(e.request, 10000).then(r => { if (r.ok) put(e.request, r.clone()); return r; });
      if (cached) { e.waitUntil(update.catch(() => {})); return cached; }
      return update.catch(() => Response.error());
    })());
  } else if (u.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.match(e.request).then(r => r || timedFetch(e.request, 15000).then(res => {
      if (res.ok) put(e.request, res.clone());
      return res;
    }).catch(() => Response.error())));
  }
});
