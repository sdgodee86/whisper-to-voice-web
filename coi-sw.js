/* GitHub Pages 不能設定標頭；由這支 service worker 補上跨來源隔離標頭，模型才能用多執行緒計算 */
self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => { const r = e.request; if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') return; if (new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r).then(q => { if (q.status === 0) return q; const h = new Headers(q.headers); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Resource-Policy', 'same-origin'); return new Response(q.body, { status: q.status, statusText: q.statusText, headers: h }); })); });
