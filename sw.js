/*
 * yacin — service worker: cache dell'app, aggiornamento periodico in background, notifiche.
 * Copyright (C) 2026 Pietro
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
importScripts('./core.js');

const CACHE = 'yacin-v11';
const SCOPE = new URL(self.registration.scope).pathname; // es. /yacin/
const SHELL = [
  './', './index.html', './app.js', './core.js', './style.css', './countries.json',
  './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png'
];
const CDN = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/globe.gl@2.46.2/dist/globe.gl.min.js',
  'https://unpkg.com/three-globe@2.45.6/example/img/earth-dark.jpg',
  'https://unpkg.com/three-globe@2.45.6/example/img/night-sky.png'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    // le librerie CDN sono facoltative: se una non si scarica l'installazione prosegue
    await Promise.all(CDN.map(u => c.add(new Request(u, { mode: 'cors' })).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // solo le proprie versioni precedenti: la stessa origine ospita anche yacin storico e altre app
    for (const k of await caches.keys()) if (k.startsWith('yacin-v') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Rete con tempo massimo: con connessione assente o "appesa" (Wi-Fi senza Internet,
// segnale debole) non si resta in attesa indefinita.
function timedFetch(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(r => { clearTimeout(t); resolve(r); }, err => { clearTimeout(t); reject(err); });
  });
}
async function put(req, res) {
  try { const c = await caches.open(CACHE); await c.put(req, res); } catch (e) { /* quota o richiesta non memorizzabile */ }
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = u.origin === self.location.origin;
  const cdn = /(^|\.)unpkg\.com$/.test(u.hostname);
  const tiles = /(^|\.)tile\.openstreetmap\.(org|fr)$|(^|\.)tile\.opentopomap\.org$|fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);

  if (own && u.pathname.includes('/data/')) {
    // dati del backend: rete (max 8 s), altrimenti l'ultima copia salvata
    const key = new Request(u.origin + u.pathname);
    e.respondWith(timedFetch(e.request, 8000).then(r => {
      if (r.ok) put(key, r.clone());
      return r;
    }).catch(async () => (await caches.match(key)) || Response.error()));
  } else if (own && u.pathname.startsWith(SCOPE + 'storico/')) {
    // l'app storico ha il suo service worker: qui nessuna intercettazione
    return;
  } else if (own) {
    // app: subito dalla cache (avvio istantaneo anche offline), aggiornamento in background.
    // La pagina dell'app sostituisce una navigazione solo per l'indirizzo dell'app stessa e solo senza rete:
    // mai per altri percorsi (es. una pagina che sul server non esiste).
    const isApp = u.pathname === SCOPE || u.pathname === SCOPE + 'index.html';
    e.respondWith((async () => {
      const cached = await caches.match(e.request, { ignoreSearch: true });
      const update = timedFetch(e.request, 10000).then(r => { if (r.ok) put(e.request, r.clone()); return r; });
      if (cached) { e.waitUntil(update.catch(() => {})); return cached; }
      try { return await update; }
      catch (err) {
        if (e.request.mode === 'navigate' && isApp) return (await caches.match('./index.html')) || Response.error();
        return Response.error();
      }
    })());
  } else if (cdn || tiles) {
    // librerie, caratteri e tasselli: cache, poi rete con tempo massimo
    e.respondWith(caches.match(e.request).then(r => r || timedFetch(e.request, 8000).then(res => {
      if (res.ok || res.type === 'opaque') put(e.request, res.clone());
      return res;
    }).catch(() => Response.error())));
  }
  // API esterne: sempre rete, nessuna intercettazione (hanno già un tempo massimo in core.js)
});

async function ensureCountries() {
  if (YACIN.countries()) return;
  const r = (await caches.match('./countries.json')) || (await fetch('./countries.json'));
  YACIN.loadCountries(await r.json());
}

async function backgroundRefresh() {
  await ensureCountries();
  const { added, cfg } = await YACIN.refreshAll({ jsonp: false });
  await notify(added, cfg);
  const clients = await self.clients.matchAll({ type: 'window' });
  for (const c of clients) c.postMessage({ type: 'refreshed' });
}

async function notify(added, cfg) {
  if (!cfg.alertsEnabled || !added.length) return;
  const sel = added.filter(i => i.severity >= cfg.alertMinSeverity).sort((a, b) => b.severity - a.severity);
  const max = 6;
  for (const inc of sel.slice(0, max)) {
    const t = YACIN.alertText(inc);
    await self.registration.showNotification(t.title, {
      body: t.body, tag: inc.id, icon: './icons/icon-192.png', badge: './icons/icon-192.png',
      data: { id: inc.id }, renotify: false, requireInteraction: inc.severity >= 5
    });
  }
  if (sel.length > max) {
    await self.registration.showNotification('yacin: altri ' + (sel.length - max) + ' nuovi incidenti', {
      body: 'Apri l’app per vederli tutti.', tag: 'yacin-summary', icon: './icons/icon-192.png', data: {}
    });
  }
  if (self.navigator.setAppBadge) self.navigator.setAppBadge(sel.length).catch(() => {});
}

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'notify') {
    e.waitUntil(YACIN.getSettings().then(cfg => notify(e.data.items, cfg)));
  }
});

// Periodic Background Sync (Chrome/Edge su Android e desktop, solo app installata)
self.addEventListener('periodicsync', e => {
  if (e.tag === 'yacin-refresh') e.waitUntil(backgroundRefresh().catch(() => {}));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const id = e.notification.data && e.notification.data.id;
  const target = './index.html' + (id ? '?inc=' + encodeURIComponent(id) : '') + '#lista';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) { c.postMessage({ type: 'open', id }); return c.focus(); }
    }
    return self.clients.openWindow(target);
  })());
});
