import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { bridge } from "./bridge.mjs";
import { homeSync } from "./home-sync.mjs";
import { proxy, transport } from "./loopback.mjs";
import { pairDevices } from "./phone-pairing.mjs";
import { publisher } from "./publisher.mjs";
import { ready, boundaries } from "./service-checks.mjs";
import { together } from "./together.mjs";

// stdout carries the pipe protocol. The driver shares the disposable
// database's network namespace. Only the publisher and proxy are exposed.
console.log = console.error;
const host = bridge();
// Keep a scenario failure if the final bridge handshake also fails.
await using cleanup = new AsyncDisposableStack();
cleanup.defer(() => host.close());
const service = "http://127.0.0.1:8080";
const site = createServer();
const controller = new AbortController();
for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(event, () => {
  process.exitCode = 1;
  controller.abort(Error("Two-device check interrupted"));
});

function closeSite() {
  site.close();
  site.closeAllConnections();
}

try {
  const { mode, suite, origin, api, first, second } = await host.call("setup");
  assert.ok(first !== second, "Expected distinct test instances");
  const { port, host: address } = new URL(origin);
  const publish = publisher(api, first, { port, html: transport(readFileSync("index.html", "utf8")) });
  const forward = proxy(origin, api, service);
  let publishing = true;
  site.on("request", (req, res) => {
    if (req.url.startsWith("/api/")) return forward(req, res);
    if (!publishing) return res.writeHead(404).end();
    if (req.headers.host === address && req.method === "GET" && /^\/[a-f0-9-]{36}$/.test(req.url))
      return res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end("<title>Fixture</title>");
    publish(req, res);
  });
  async function start(name, id) {
    await host.call("start", name);
    await ready(service, api, id);
    if (!site.listening) await once(site.listen(8081, "0.0.0.0"), "listening");
  }
  await start("first", first);
  await boundaries(service, api);
  const completed = await together({
    origin, api, instance: first, signal: controller.signal,
    async pair(desktop, phone) {
      return pairDevices(desktop, phone, await host.call("invitation"));
    },
    async stop() {
      publishing = false;
      closeSite();
      await host.call("stop");
    },
    replace: () => start("second", second),
    async restore() {
      await host.call("stop");
      await start("first", first);
    },
    async sync(browsers, offline) {
      publishing = true;
      await homeSync({
        ...browsers,
        invitation: () => host.call("invitation"),
        expire: account => host.call("expire", account),
        committed: account => host.call("committed", account),
      }, offline);
    },
  }, mode, host, suite);
  controller.signal.throwIfAborted();
  await host.call("complete", completed);
} finally {
  if (site.listening) closeSite();
}
