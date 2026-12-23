// The static publisher prepends the shell manifest to this worker.
const files = new Map(shell.files.map(([path, integrity]) => {
  const request = new Request(path, { integrity, credentials: "omit", redirect: "error", cache: "no-store" });
  return [request.url, request];
}));

async function install() {
  // addAll commits the complete version atomically. Keep the current
  // worker and its cache if a file is missing or belongs to another build.
  const existing = await caches.has(shell.version);
  const cache = await caches.open(shell.version);
  try {
    await cache.addAll([...files.values()]);
  } catch (error) {
    if (!existing) await caches.delete(shell.version);
    throw error;
  }
}

async function activate() {
  // Let open tabs finish with their own version before removing its files.
  for (const name of await caches.keys())
    if (name.startsWith(shell.prefix) && name !== shell.version) await caches.delete(name);
  await self.clients.claim();
}

async function serve(file) {
  const cache = await caches.open(shell.version);
  const cached = await cache.match(file);
  if (cached) return cached;
  // Repair an evicted file only from the same build.
  await cache.add(file);
  return cache.match(file);
}

self.addEventListener("install", event => event.waitUntil(install()));
self.addEventListener("activate", event => event.waitUntil(activate()));
self.addEventListener("fetch", event => {
  const { request } = event;
  const file = files.get(request.url);
  if (!file || request.method !== "GET" || request.headers.has("Authorization")) return;
  event.respondWith(serve(file));
});
