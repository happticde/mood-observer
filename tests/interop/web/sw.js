// Cache only fixed same-origin assets. Never intercept the relay or the network probe.
const shell = ["/", "/start.mjs", "/vault.mjs", "/transfer.mjs", "/hpke.mjs"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open("shell").then(cache => cache.addAll(shell)));
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method === "GET" && url.origin === location.origin && shell.includes(url.pathname))
    event.respondWith(caches.match(event.request));
});
