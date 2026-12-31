const CACHE = "matai-asiti-v3-ori-3";
const ASSETS = ["./", "./index.html", "./ori.js", "./style.css", "./icon.svg", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-180.png"];
const files = new Set(ASSETS.map(x=>new URL(x,self.registration.scope).href));
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS.map(x=>new Request(x+"?v="+CACHE,{cache:"reload"}))))
    .then(()=>self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("matai-asiti-") && k !== CACHE).map(k => caches.delete(k))))
    .then(()=>self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || e.request.headers.has("authorization")) return;
  const url = new URL(e.request.url);
  url.search="";
  if(!files.has(url.href))return;
  e.respondWith(caches.open(CACHE).then(c=>c.match(url.href,{ignoreSearch:true})).then(hit=>hit||fetch(e.request)));
});
